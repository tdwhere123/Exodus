import { T, useGT, useLocale } from "gt-react";
import { useId } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { Switch } from "~/ui/primitives/switch";
import type {
  FollowUpBehaviorPreference,
  GeneralSettingsData,
  NotificationModePreference,
  QuitConfirmationPreference,
  SendShortcutPreference,
  ToolCallVisibilityPreference,
} from "./settingsTypes";

export interface GeneralSettingsSectionProps {
  readonly locale?: "zh" | "en" | undefined;
  readonly onLocaleChange?: ((locale: "zh" | "en") => void) | undefined;
  readonly general?: GeneralSettingsData | undefined;
  readonly onChangeGeneral?: ((patch: Partial<GeneralSettingsData>) => void) | undefined;
}

const DEFAULT_GENERAL: GeneralSettingsData = {
  sendShortcut: "enter",
  followUpBehavior: "steer",
  toolCallVisibility: "showAll",
  promptSuggestionsEnabled: false,
  notificationMode: "off",
  inAppNotificationsEnabled: false,
  confirmQuit: "hold",
  confirmTerminalClose: true,
  keepAwakeWhileAgentsWork: true,
};

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/iu.test(source);
}

export function GeneralSettingsSection({
  locale,
  onLocaleChange,
  general: providedGeneral,
  onChangeGeneral,
}: GeneralSettingsSectionProps) {
  const gt = useGT();
  const currentLocale = useLocale();
  const promptSuggestionsId = useId();
  const inAppNotificationsId = useId();
  const confirmTerminalId = useId();
  const keepAwakeId = useId();

  const general = providedGeneral ?? DEFAULT_GENERAL;
  const isApple = isApplePlatform();
  const modKey = isApple ? "⌘" : "Ctrl";
  const resolvedLocale: "zh" | "en" = locale ?? (currentLocale.startsWith("zh") ? "zh" : "en");

  const sendShortcutItems: ReadonlyArray<SegmentedControlItem<SendShortcutPreference>> = [
    { id: "enter", label: <T>Enter</T>, disabled: !onChangeGeneral },
    {
      id: "mod-enter",
      label: gt("{mod}+Enter", { mod: modKey }),
      disabled: !onChangeGeneral,
    },
  ];
  const resolvedSendShortcut: SendShortcutPreference =
    general.sendShortcut === "enter" ? "enter" : "mod-enter";

  const followUpItems: ReadonlyArray<SegmentedControlItem<FollowUpBehaviorPreference>> = [
    { id: "steer", label: <T>Steer</T>, disabled: !onChangeGeneral },
    { id: "queue", label: <T>Queue</T>, disabled: !onChangeGeneral },
  ];

  const toolVisibilityLabel = (value: ToolCallVisibilityPreference) => {
    switch (value) {
      case "showAll":
        return gt("Expanded");
      case "hideSuccessful":
        return gt("Compact");
      case "hideAll":
      case "zen":
        return gt("Minimal");
    }
  };
  const resolvedToolVisibility: ToolCallVisibilityPreference =
    general.toolCallVisibility === "zen" ? "hideAll" : general.toolCallVisibility;

  const notificationModeLabel = (value: NotificationModePreference) => {
    switch (value) {
      case "off":
        return gt("Off");
      case "notifications":
        return gt("System alerts");
      case "sound":
        return gt("Sound only");
      case "notifications-and-sound":
        return gt("Alerts and sound");
    }
  };

  const confirmQuitItems: ReadonlyArray<SegmentedControlItem<QuitConfirmationPreference>> = [
    { id: "direct", label: <T>Immediate</T>, disabled: !onChangeGeneral },
    { id: "hold", label: <T>Hold to quit</T>, disabled: !onChangeGeneral },
    { id: "double-click", label: <T>Press twice</T>, disabled: !onChangeGeneral },
  ];

  return (
    <>
      <FormSection title={<T>Language &amp; input</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Interface language</T>}
            description={<T>Applies across menus, settings, and workspace chrome.</T>}
            control={
              <SegmentedControl
                ariaLabel={gt("Interface language")}
                items={[
                  // oxlint-disable-next-line exodus/no-untranslated-copy -- show each language in its own native script
                  { id: "en", label: "English", disabled: !onLocaleChange },
                  // oxlint-disable-next-line exodus/no-untranslated-copy -- show each language in its own native script
                  { id: "zh", label: "中文", disabled: !onLocaleChange },
                ]}
                value={resolvedLocale}
                onValueChange={(next) => onLocaleChange?.(next)}
              />
            }
          />
          <FormRow
            label={<T>Send shortcut</T>}
            description={<T>Choose which key combination submits a message from the composer.</T>}
            control={
              <SegmentedControl
                ariaLabel={gt("Send shortcut")}
                items={sendShortcutItems}
                value={resolvedSendShortcut}
                onValueChange={(sendShortcut) => onChangeGeneral?.({ sendShortcut })}
              />
            }
          />
          <FormRow
            label={<T>Follow-up behavior</T>}
            description={
              <T>Steer redirects an active turn; queue sends your message after it finishes.</T>
            }
            control={
              <SegmentedControl
                ariaLabel={gt("Follow-up behavior")}
                items={followUpItems}
                value={general.followUpBehavior}
                onValueChange={(followUpBehavior) => onChangeGeneral?.({ followUpBehavior })}
              />
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Conversation display</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Tool call visibility</T>}
            description={<T>Control how much tool activity stays visible in the conversation.</T>}
            control={
              <Select
                value={resolvedToolVisibility}
                disabled={!onChangeGeneral}
                onValueChange={(value) => {
                  if (value === "showAll" || value === "hideSuccessful" || value === "hideAll") {
                    onChangeGeneral?.({ toolCallVisibility: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  data-slot="settings-select-trigger"
                  aria-label={gt("Tool call visibility")}
                >
                  <SelectValue>{toolVisibilityLabel(resolvedToolVisibility)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="showAll">
                    <T>Expanded</T>
                  </SelectItem>
                  <SelectItem value="hideSuccessful">
                    <T>Compact</T>
                  </SelectItem>
                  <SelectItem value="hideAll">
                    <T>Minimal</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <FormRow
            label={<T>Prompt suggestions</T>}
            description={<T>Suggest likely follow-up prompts after completed turns.</T>}
            htmlFor={promptSuggestionsId}
            control={
              <Switch
                id={promptSuggestionsId}
                disabled={!onChangeGeneral}
                checked={general.promptSuggestionsEnabled}
                onCheckedChange={(promptSuggestionsEnabled) =>
                  onChangeGeneral?.({ promptSuggestionsEnabled })
                }
              />
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Notifications</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Notification mode</T>}
            description={<T>Controls desktop alerts and sound when a turn needs your attention.</T>}
            control={
              <Select
                value={general.notificationMode}
                disabled={!onChangeGeneral}
                onValueChange={(value) => {
                  if (
                    value === "off" ||
                    value === "notifications" ||
                    value === "sound" ||
                    value === "notifications-and-sound"
                  ) {
                    onChangeGeneral?.({ notificationMode: value });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  data-slot="settings-select-trigger"
                  aria-label={gt("Notification mode")}
                >
                  <SelectValue>{notificationModeLabel(general.notificationMode)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="off">
                    <T>Off</T>
                  </SelectItem>
                  <SelectItem value="notifications">
                    <T>System alerts</T>
                  </SelectItem>
                  <SelectItem value="sound">
                    <T>Sound only</T>
                  </SelectItem>
                  <SelectItem value="notifications-and-sound">
                    <T>Alerts and sound</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <FormRow
            label={<T>In-app notifications</T>}
            description={<T>Show subtle banners inside the workspace for attention items.</T>}
            htmlFor={inAppNotificationsId}
            control={
              <Switch
                id={inAppNotificationsId}
                disabled={!onChangeGeneral}
                checked={general.inAppNotificationsEnabled}
                onCheckedChange={(inAppNotificationsEnabled) =>
                  onChangeGeneral?.({ inAppNotificationsEnabled })
                }
              />
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Desktop & window safety</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Quit confirmation</T>}
            description={<T>Prevent accidentally closing the desktop window during active work.</T>}
            control={
              <SegmentedControl
                ariaLabel={gt("Quit confirmation")}
                items={confirmQuitItems}
                value={general.confirmQuit}
                onValueChange={(confirmQuit) => onChangeGeneral?.({ confirmQuit })}
              />
            }
          />
          <FormRow
            label={<T>Confirm before closing active terminals</T>}
            description={<T>Ask for confirmation when closing a running terminal session.</T>}
            htmlFor={confirmTerminalId}
            control={
              <Switch
                id={confirmTerminalId}
                disabled={!onChangeGeneral}
                checked={general.confirmTerminalClose}
                onCheckedChange={(confirmTerminalClose) =>
                  onChangeGeneral?.({ confirmTerminalClose })
                }
              />
            }
          />
        </InsetGroup>
        <details data-slot="settings-secondary-disclosure">
          <summary>
            <T>Power and background work</T>
          </summary>
          <InsetGroup>
            <FormRow
              label={<T>Keep host awake while agents work</T>}
              description={<T>Prevents idle system sleep while a turn or worker is running.</T>}
              htmlFor={keepAwakeId}
              control={
                <Switch
                  id={keepAwakeId}
                  disabled={!onChangeGeneral}
                  checked={general.keepAwakeWhileAgentsWork}
                  onCheckedChange={(keepAwakeWhileAgentsWork) =>
                    onChangeGeneral?.({ keepAwakeWhileAgentsWork })
                  }
                />
              }
            />
          </InsetGroup>
        </details>
      </FormSection>
    </>
  );
}
