import { T, useGT, Var } from "gt-react";
import { useId, useState, type FormEvent } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowCounterClockwise, CaretRight, House, PencilSimple, Plus, Trash } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import {
  formatCountValue,
  type AuthorizedProjectItem,
  type ProjectsSettingsData,
  type SpacesSettingsData,
  type ThreadEnvModePreference,
  type WorktreeDefaultsData,
} from "./settingsTypes";
import { ViewPluginCatalog } from "./ViewPluginCatalog";
import "./settings.css";

export {
  DevicesSettingsSection,
  type DevicesSettingsSectionProps,
} from "./sections/DevicesSettingsSection";
export {
  DiagnosticsSettingsSection,
  type DiagnosticsSettingsSectionProps,
} from "./sections/DiagnosticsSettingsSection";

export interface SpacesSettingsSectionProps {
  readonly spaces: SpacesSettingsData;
  readonly onRestoreDefaultSpaces?: () => void;
  readonly onRenameSpace?: ((spaceId: string, name: string) => void) | undefined;
  readonly onDeleteSpace?: ((spaceId: string) => void) | undefined;
  readonly onToggleViewCapability?: (capabilityId: string, enabled: boolean) => void;
}

function SpaceRow({
  space,
  onRenameSpace,
  onDeleteSpace,
}: { space: SpacesSettingsData["spaces"][number] } & Pick<
  SpacesSettingsSectionProps,
  "onRenameSpace" | "onDeleteSpace"
>) {
  const gt = useGT();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(space.name);

  const handleSubmitRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    onRenameSpace?.(space.id, trimmed);
    setRenaming(false);
  };

  return (
    <FormRow
      label={
        renaming ? (
          <form data-slot="settings-inline-form" onSubmit={handleSubmitRename}>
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
              onClick={() => {
                setDraftName(space.name);
                setRenaming(false);
              }}
            >
              <T>Cancel</T>
            </Button>
          </form>
        ) : (
          <span data-slot="settings-inline-row-lead">
            {space.isDefault ? <House size={15} weight="regular" aria-hidden="true" /> : null}
            <span>{space.name}</span>
            {space.isDefault ? (
              <Badge size="sm" variant="secondary">
                <T>Protected</T>
              </Badge>
            ) : null}
          </span>
        )
      }
      description={
        <T>
          <Var>{formatCountValue(space.viewCount)}</Var> views
        </T>
      }
      control={
        !renaming ? (
          <>
            {!space.isDefault && onRenameSpace ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Rename {name}", { name: space.name })}
                onClick={() => {
                  setDraftName(space.name);
                  setRenaming(true);
                }}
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
  spaces,
  onRestoreDefaultSpaces,
  onRenameSpace,
  onDeleteSpace,
  onToggleViewCapability,
}: SpacesSettingsSectionProps) {
  return (
    <>
      <FormSection
        title={<T>Spaces</T>}
        action={
          onRestoreDefaultSpaces ? (
            <Button size="xs" variant="ghost-muted" onClick={onRestoreDefaultSpaces}>
              <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Restore system default</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          {spaces.spaces.length === 0 ? (
            <FormRow
              label={<T>No spaces yet</T>}
              description={<T>Restore the default space to reset your layout.</T>}
            />
          ) : (
            spaces.spaces.map((space) => (
              <SpaceRow
                key={space.id}
                space={space}
                onRenameSpace={onRenameSpace}
                onDeleteSpace={onDeleteSpace}
              />
            ))
          )}
        </InsetGroup>
      </FormSection>

      <ViewPluginCatalog
        capabilities={spaces.viewCapabilities}
        onToggleViewCapability={onToggleViewCapability}
      />
    </>
  );
}

export interface ProjectsSettingsSectionProps {
  readonly projects: ProjectsSettingsData;
  readonly onAddProjectFolder?: () => void;
  readonly onToggleProjectBotGrant?:
    | ((projectId: string, botId: string, granted: boolean) => void)
    | undefined;
  readonly onRevokeProjectFolder?: (projectId: string) => void;
  readonly onDeleteProjectFolder?: ((projectId: string) => void) | undefined;
  readonly onUpdateWorktreeDefaults?: ((patch: Partial<WorktreeDefaultsData>) => void) | undefined;
}

function ProjectFolderRow({
  folder,
  onToggleProjectBotGrant,
  onRevokeProjectFolder,
  onDeleteProjectFolder,
}: {
  readonly folder: AuthorizedProjectItem;
  readonly onToggleProjectBotGrant?:
    | ((projectId: string, botId: string, granted: boolean) => void)
    | undefined;
  readonly onRevokeProjectFolder?: ((projectId: string) => void) | undefined;
  readonly onDeleteProjectFolder?: ((projectId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const hasZeroGrants = folder.activeGrantCount === 0;
  const hasBotGrants = Boolean(folder.botGrants && folder.botGrants.length > 0);

  return (
    <div data-slot="project-folder-item">
      <FormRow
        label={
          hasBotGrants ? (
            <button
              type="button"
              data-slot="project-folder-expand"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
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
            {hasZeroGrants ? (
              <Badge size="sm" variant="secondary">
                <T>No Bots granted</T>
              </Badge>
            ) : folder.scopeLabel ? (
              <Badge size="sm" variant="secondary">
                {folder.scopeLabel}
              </Badge>
            ) : null}
            {onRevokeProjectFolder && !hasZeroGrants ? (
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

      {hasBotGrants ? (
        <RevealDisclosure open={expanded}>
          <div data-slot="project-bot-grants-list">
            {folder.botGrants?.map((botGrant) => (
              <div key={botGrant.botId} data-slot="project-bot-grant-row">
                <span data-slot="project-bot-grant-name">{botGrant.botName}</span>
                <Switch
                  size="sm"
                  checked={botGrant.granted}
                  disabled={!onToggleProjectBotGrant}
                  aria-label={gt("Grant {bot} access to {project}", {
                    bot: botGrant.botName,
                    project: folder.name,
                  })}
                  onCheckedChange={(checked) =>
                    onToggleProjectBotGrant?.(folder.id, botGrant.botId, checked)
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
}: ProjectsSettingsSectionProps) {
  const gt = useGT();
  const autoPullId = useId();
  const cleanupId = useId();
  const worktreeDefaults = projects.worktreeDefaults;
  const [dirDraft, setDirDraft] = useState(worktreeDefaults?.worktreesDirectory ?? "");
  const [lastSyncedDir, setLastSyncedDir] = useState(worktreeDefaults?.worktreesDirectory ?? "");

  if ((worktreeDefaults?.worktreesDirectory ?? "") !== lastSyncedDir) {
    const nextDir = worktreeDefaults?.worktreesDirectory ?? "";
    setLastSyncedDir(nextDir);
    setDirDraft(nextDir);
  }

  const threadEnvItems: ReadonlyArray<SegmentedControlItem<ThreadEnvModePreference>> = [
    { id: "inherit", label: <T>Project default</T>, disabled: !onUpdateWorktreeDefaults },
    { id: "local", label: <T>Local checkout</T>, disabled: !onUpdateWorktreeDefaults },
    { id: "worktree", label: <T>Worktree</T>, disabled: !onUpdateWorktreeDefaults },
  ];

  const commitWorktreeDir = () => {
    const trimmed = dirDraft.trim();
    if (trimmed !== (worktreeDefaults?.worktreesDirectory ?? "")) {
      onUpdateWorktreeDefaults?.({ worktreesDirectory: trimmed });
    }
  };

  return (
    <>
      <FormSection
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
        <InsetGroup>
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
        </InsetGroup>
      </FormSection>

      {worktreeDefaults ? (
        <FormSection title={<T>Git & worktree defaults</T>}>
          <InsetGroup>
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
                  onBlur={commitWorktreeDir}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.currentTarget.blur();
                    }
                  }}
                />
              }
            />
            <FormRow
              label={<T>Default session workspace</T>}
              description={<T>Controls whether new sessions start in-place or in a worktree.</T>}
              control={
                <SegmentedControl
                  ariaLabel={gt("Default session workspace")}
                  items={threadEnvItems}
                  value={worktreeDefaults.defaultThreadEnvMode}
                  onValueChange={(defaultThreadEnvMode) =>
                    onUpdateWorktreeDefaults?.({ defaultThreadEnvMode })
                  }
                />
              }
            />
            <FormRow
              label={<T>Auto-pull default branch</T>}
              description={<T>Fetch and fast-forward default branches when creating worktrees.</T>}
              htmlFor={autoPullId}
              control={
                <Switch
                  id={autoPullId}
                  disabled={!onUpdateWorktreeDefaults}
                  checked={worktreeDefaults.defaultAutoPull}
                  onCheckedChange={(defaultAutoPull) =>
                    onUpdateWorktreeDefaults?.({ defaultAutoPull })
                  }
                />
              }
            />
            <FormRow
              label={<T>Automatic worktree cleanup</T>}
              description={<T>Clean up merged and inactive worktrees automatically.</T>}
              htmlFor={cleanupId}
              control={
                <>
                  {worktreeDefaults.worktreeCleanupEnabled ? (
                    <Select
                      value={String(worktreeDefaults.worktreeCleanupAfterDays)}
                      disabled={!onUpdateWorktreeDefaults}
                      onValueChange={(value) => {
                        const days = Number(value);
                        if (Number.isFinite(days) && days > 0) {
                          onUpdateWorktreeDefaults?.({ worktreeCleanupAfterDays: days });
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={gt("Worktree retention days")}
                        data-slot="settings-compact-select"
                      >
                        <SelectValue>
                          <T>
                            <Var>{worktreeDefaults.worktreeCleanupAfterDays}</Var>d
                          </T>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {[7, 14, 30, 60].map((days) => (
                          <SelectItem key={days} value={String(days)}>
                            <T>
                              <Var>{days}</Var> days
                            </T>
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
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
          </InsetGroup>
        </FormSection>
      ) : null}
    </>
  );
}
