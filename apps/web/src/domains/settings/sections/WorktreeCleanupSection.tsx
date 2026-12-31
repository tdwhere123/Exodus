import type { WorktreeCleanupRules } from "@exodus/contracts/host";
import { T, useGT, Var } from "gt-react";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "../fields/SettingsFields";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import type { ProjectPreferences, WorktreeDefaults, WorktreeDefaultsPatch } from "../settingsTypes";

function retentionOptions(current: number | null, settled: boolean) {
  const days = new Set([1, 7, 14, 30, 60]);
  if (current !== null && current !== 0) days.add(current);
  return [
    { value: "never", label: <T>Never</T> },
    ...(settled ? [{ value: "0", label: <T>Immediately</T> }] : []),
    ...Array.from(days)
      .sort((a, b) => a - b)
      .map((n) => ({
        value: String(n),
        label:
          n === 1 ? (
            <T>1 day</T>
          ) : (
            <T>
              <Var>{n}</Var> days
            </T>
          ),
      })),
  ];
}

function CleanupFields({
  rules,
  onChange,
}: {
  readonly rules: WorktreeCleanupRules;
  readonly onChange: ((patch: Partial<WorktreeCleanupRules>) => void) | undefined;
}) {
  const gt = useGT();
  const disabled = !onChange;
  const edit = (patch: Partial<WorktreeCleanupRules>) => onChange?.(patch);
  return (
    <>
      <SettingsSelectRow
        label={<T>After inactivity</T>}
        ariaLabel={gt("Worktree retention days")}
        value={String(rules.worktreeAfterDays ?? "never")}
        disabled={disabled}
        options={retentionOptions(rules.worktreeAfterDays, false)}
        onValueChange={(days) =>
          edit({ worktreeAfterDays: days === "never" ? null : Number(days) })
        }
      />
      <SettingsSelectRow
        label={<T>After a conversation settles</T>}
        value={String(rules.worktreeSettledAfterDays ?? "never")}
        disabled={disabled}
        options={retentionOptions(rules.worktreeSettledAfterDays, true)}
        onValueChange={(days) =>
          edit({ worktreeSettledAfterDays: days === "never" ? null : Number(days) })
        }
      />
      <SettingsSwitchRow
        label={<T>When the branch is merged</T>}
        disabled={disabled}
        checked={rules.worktreeOnMerge}
        onCheckedChange={(worktreeOnMerge) => edit({ worktreeOnMerge })}
      />
      <SettingsSwitchRow
        label={<T>When the conversation is deleted</T>}
        disabled={disabled}
        checked={rules.worktreeOnDelete}
        onCheckedChange={(worktreeOnDelete) => edit({ worktreeOnDelete })}
      />
      <SettingsSwitchRow
        label={<T>Unchanged worktrees after completion or archiving</T>}
        disabled={disabled}
        checked={rules.worktreeUnchanged}
        onCheckedChange={(worktreeUnchanged) => edit({ worktreeUnchanged })}
      />
      <SettingsSelectRow<WorktreeCleanupRules["worktreeKeepWhen"]>
        label={<T>Keep worktrees with</T>}
        disabled={disabled}
        value={rules.worktreeKeepWhen}
        options={[
          ["any-local-files", <T key="local">Any local files</T>],
          ["tracked-changes", <T key="tracked">Changes to tracked files</T>],
          ["uncommitted-changes", <T key="changed">Uncommitted changes</T>],
        ]}
        onValueChange={(worktreeKeepWhen) => edit({ worktreeKeepWhen })}
      />
    </>
  );
}

export function WorktreeCleanupSection({
  defaults: { cleanupMode, cleanupRules: rules },
  onUpdate,
}: {
  readonly defaults: WorktreeDefaults;
  readonly onUpdate: ((patch: WorktreeDefaultsPatch) => void) | undefined;
}) {
  const gt = useGT();
  const edit = (patch: Partial<WorktreeCleanupRules>) =>
    onUpdate?.({ worktreeCleanup: { mode: "custom", rules: patch } });

  const fields = (
    <CleanupFields
      rules={rules}
      onChange={onUpdate && cleanupMode === "custom" ? edit : undefined}
    />
  );
  return (
    <>
      <SettingsGroup title={<T>Automatic worktree cleanup</T>}>
        <SettingsSelectRow<WorktreeDefaults["cleanupMode"]>
          label={<T>Cleanup policy</T>}
          ariaLabel={gt("Cleanup policy")}
          description={<T>Applies to projects without their own cleanup rules.</T>}
          value={cleanupMode}
          disabled={!onUpdate}
          options={[
            ["inherit", <T key="inherit">Use storage defaults</T>],
            ["off", <T key="off">Off</T>],
            ["custom", <T key="custom">Custom</T>],
          ]}
          onValueChange={(mode) => {
            if (mode === "custom") {
              // Starting from Off must not silently turn on unrelated deletion triggers.
              edit(cleanupMode === "off" ? rules : {});
            } else {
              onUpdate?.({ worktreeCleanup: mode === "off" ? { mode } : null });
            }
          }}
        />
        {cleanupMode === "custom" ? fields : null}
      </SettingsGroup>
      {cleanupMode === "inherit" ? (
        <SettingsDisclosure summary={<T>View inherited rules</T>}>
          <InsetGroup>{fields}</InsetGroup>
        </SettingsDisclosure>
      ) : null}
    </>
  );
}

export function ProjectPreferenceFields({
  preferences: p,
  folder,
  onUpdate,
}: {
  readonly preferences: ProjectPreferences;
  readonly folder: string;
  readonly onUpdate: SettingsSurfaceProps["onUpdateProjectPreference"];
}) {
  const gt = useGT();
  const fields = (
    <CleanupFields
      rules={p.rules}
      onChange={
        onUpdate && p.cleanup === "custom"
          ? (rules) =>
              onUpdate({
                projectId: p.projectId,
                key: "worktreeCleanup",
                value: { mode: "custom", rules },
              })
          : undefined
      }
    />
  );
  return (
    <div role="group" aria-label={gt("Preferences for {project}", { project: folder })}>
      <SettingsSelectRow<ProjectPreferences["reply"]>
        label={<T>Reply display</T>}
        ariaLabel={gt("Reply display for {project}", { project: folder })}
        value={p.reply}
        disabled={!onUpdate}
        options={[
          [
            "inherit",
            p.hostReply === "turn" ? (
              <T key="inherit">Use host: full reply</T>
            ) : p.hostReply === "paragraph" ? (
              <T key="inherit">Use host: by paragraph</T>
            ) : (
              <T key="inherit">Use host: continuous</T>
            ),
          ],
          ["continuous", <T key="continuous">Continuous</T>],
          ["paragraph", <T key="paragraph">By paragraph</T>],
          ["turn", <T key="turn">Full reply</T>],
        ]}
        onValueChange={(value) =>
          onUpdate?.({ projectId: p.projectId, key: "responseStreamingMode", value })
        }
      />
      <SettingsSelectRow<ProjectPreferences["cleanup"]>
        label={<T>Cleanup policy</T>}
        ariaLabel={gt("Cleanup policy for {project}", { project: folder })}
        value={p.cleanup}
        disabled={!onUpdate}
        options={[
          [
            "inherit",
            p.hostCleanup === "off" ? (
              <T key="inherit">Use host: off</T>
            ) : p.hostCleanup === "custom" ? (
              <T key="inherit">Use host: custom rules</T>
            ) : (
              <T key="inherit">Use host: storage defaults</T>
            ),
          ],
          ["storage", <T key="storage">Use storage defaults</T>],
          ["off", <T key="off">Off</T>],
          ["custom", <T key="custom">Custom</T>],
        ]}
        onValueChange={(mode) =>
          onUpdate?.({
            projectId: p.projectId,
            key: "worktreeCleanup",
            value:
              mode === "inherit"
                ? "inherit"
                : mode === "storage"
                  ? null
                  : mode === "off"
                    ? { mode: "off" }
                    : { mode: "custom", rules: {} },
          })
        }
      />
      {p.cleanup === "custom" ? fields : null}
      {p.cleanup === "storage" || (p.cleanup === "inherit" && p.hostCleanup !== "off") ? (
        <SettingsDisclosure summary={<T>View inherited rules</T>}>
          <InsetGroup>{fields}</InsetGroup>
        </SettingsDisclosure>
      ) : null}
    </div>
  );
}
