import type { WorktreeCleanupRules } from "@exodus/contracts/host";
import { T, useGT, Var } from "gt-react";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "../fields/SettingsFields";
import type { WorktreeDefaults, WorktreeDefaultsPatch } from "../worktreePreferences";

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

export function WorktreeCleanupSection({
  defaults: { cleanupMode, cleanupRules: rules },
  onUpdate,
}: {
  readonly defaults: WorktreeDefaults;
  readonly onUpdate: ((patch: WorktreeDefaultsPatch) => void) | undefined;
}) {
  const gt = useGT();
  const disabled = !onUpdate || cleanupMode !== "custom";
  const edit = (patch: Partial<WorktreeCleanupRules>) =>
    onUpdate?.({ worktreeCleanup: { mode: "custom", rules: patch } });

  const fields = (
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
      <FormRow
        label={<T>Keep worktrees with</T>}
        control={
          rules.worktreeKeepWhen === "any-local-files" ? (
            <T>Any local files</T>
          ) : rules.worktreeKeepWhen === "tracked-changes" ? (
            <T>Changes to tracked files</T>
          ) : (
            <T>Uncommitted changes</T>
          )
        }
      />
    </>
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
