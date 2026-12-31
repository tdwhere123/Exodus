import { T, useGT, useLocale } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { VoiceSettingsSection } from "~/domains/interaction/voice/voiceSettings";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import { DEFAULT_GENERAL, type GeneralSettingsData } from "./settingsTypes";

const modKey = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/iu.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`)
    ? "⌘"
    : "Ctrl";

const readNotificationPermission = () =>
  typeof Notification === "undefined" ? null : Notification.permission;

function NotificationPermissionRow() {
  const [permission, setPermission] = useState(readNotificationPermission);
  const [requesting, setRequesting] = useState(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Refresh browser permission when returning from device settings.
  useEffect(() => {
    const refresh = () => setPermission(readNotificationPermission());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  if (permission === "granted") return null;
  const request = async () => {
    setRequesting(true);
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setPermission(null);
    }
    setRequesting(false);
  };
  return (
    <FormRow
      label={<T>System notification permission</T>}
      description={
        permission === "denied" ? (
          <T>Allow notifications in your browser or device settings.</T>
        ) : permission === null ? (
          <T>This client cannot request notifications. You can use in-app banners.</T>
        ) : null
      }
      control={
        permission === "default" ? (
          <Button size="sm" variant="secondary" disabled={requesting} onClick={request}>
            <T>Allow notifications</T>
          </Button>
        ) : null
      }
    />
  );
}

export function GeneralSettingsSection(
  p: Pick<
    SettingsSurfaceProps,
    | "locale"
    | "onLocaleChange"
    | "general"
    | "onChangeGeneral"
    | "sourceAlertsSlot"
    | "devices"
    | "environmentId"
    | "environmentLabel"
    | "onToggleSpeech"
    | "onChangeSpeechSettings"
  >,
) {
  const { locale, onLocaleChange, general: provided, onChangeGeneral } = p;
  const gt = useGT();
  const currentLocale = useLocale();
  const g = provided ?? DEFAULT_GENERAL;
  const resolvedLocale: "zh" | "en" = locale ?? (currentLocale.startsWith("zh") ? "zh" : "en");
  const toolVisibility: GeneralSettingsData["toolCallVisibility"] =
    g.toolCallVisibility === "zen" ? "hideAll" : g.toolCallVisibility;
  const off = !onChangeGeneral;
  const quiet = g.notificationQuietHours;
  const hostReady = g.hostAccess !== "pending";
  const hostOff = off || !hostReady || g.hostAccess === "readOnly";

  const sw = (
    k: "inAppNotificationsEnabled" | "confirmTerminalClose" | "keepAwakeWhileAgentsWork",
    label: ReactNode,
    description?: ReactNode,
  ) => (
    <SettingsSwitchRow
      label={label}
      description={description}
      disabled={k === "keepAwakeWhileAgentsWork" ? hostOff : off}
      checked={g[k]}
      onCheckedChange={(v) => onChangeGeneral?.({ [k]: v })}
    />
  );

  return (
    <>
      <SettingsGroup title={<T>Language &amp; input</T>}>
        <SettingsSegmentedRow
          label={<T>Interface language</T>}
          ariaLabel={gt("Interface language")}
          value={resolvedLocale}
          disabled={!onLocaleChange}
          items={[
            ["en", "English"],
            ["zh", "中文"],
          ]}
          onValueChange={(next) => onLocaleChange?.(next)}
        />
        <SettingsSegmentedRow
          rowKey="send-shortcut"
          label={<T>Send shortcut</T>}
          ariaLabel={gt("Send shortcut")}
          value={g.sendShortcut === "enter" ? "enter" : "mod-enter"}
          disabled={off}
          items={[
            ["enter", <T key="enter">Enter</T>],
            ["mod-enter", gt("{mod}+Enter", { mod: modKey() })],
          ]}
          onValueChange={(sendShortcut) => onChangeGeneral?.({ sendShortcut })}
        />
        <SettingsSegmentedRow
          label={<T>Follow-up behavior</T>}
          ariaLabel={gt("Follow-up behavior")}
          description={
            <T>Steer redirects an active turn; queue sends your message after it finishes.</T>
          }
          value={g.followUpBehavior}
          disabled={off}
          items={[
            ["steer", <T key="steer">Steer</T>],
            ["queue", <T key="queue">Queue</T>],
          ]}
          onValueChange={(followUpBehavior) => onChangeGeneral?.({ followUpBehavior })}
        />
        <SettingsSegmentedRow<GeneralSettingsData["workLocationDisplay"]>
          rowKey="work-location"
          label={<T>Path display</T>}
          ariaLabel={gt("Path display")}
          description={<T>Changes how paths appear without changing the folder or permissions.</T>}
          value={g.workLocationDisplay}
          optimistic={false}
          disabled={off}
          items={[
            ["smart", <T key="smart">Smart</T>],
            ["relative", <T key="relative">Relative path</T>],
            ["full", <T key="full">Full path</T>],
          ]}
          onValueChange={(workLocationDisplay) => onChangeGeneral?.({ workLocationDisplay })}
        />
      </SettingsGroup>

      <SettingsGroup
        title={<T>Conversation display</T>}
        description={
          !hostReady
            ? gt("Waiting for host preferences…")
            : g.hostAccess === "readOnly"
              ? gt("Reply display is read-only on this host.")
              : undefined
        }
      >
        {hostReady ? (
          <SettingsSegmentedRow<GeneralSettingsData["responseStreamingMode"]>
            label={<T>Reply display</T>}
            ariaLabel={gt("Reply display")}
            description={<T>Show replies continuously, by paragraph, or when complete.</T>}
            value={g.responseStreamingMode}
            optimistic={false}
            disabled={hostOff}
            items={[
              ["continuous", <T key="continuous">Continuous</T>],
              ["paragraph", <T key="paragraph">By paragraph</T>],
              ["turn", <T key="turn">Full reply</T>],
            ]}
            onValueChange={(responseStreamingMode) => onChangeGeneral?.({ responseStreamingMode })}
          />
        ) : null}
        <SettingsSelectRow<GeneralSettingsData["toolCallVisibility"]>
          rowKey="tool-visibility"
          label={<T>Tool call visibility</T>}
          ariaLabel={gt("Tool call visibility")}
          value={toolVisibility}
          disabled={off}
          selectedLabel={
            toolVisibility === "showAll"
              ? gt("Expanded")
              : toolVisibility === "hideSuccessful"
                ? gt("Compact")
                : gt("Minimal")
          }
          options={[
            ["showAll", <T key="showAll">Expanded</T>],
            ["hideSuccessful", <T key="hideSuccessful">Compact</T>],
            ["hideAll", <T key="hideAll">Minimal</T>],
          ]}
          onValueChange={(toolCallVisibility) => onChangeGeneral?.({ toolCallVisibility })}
        />
      </SettingsGroup>

      <SettingsGroup title={<T>Notifications</T>}>
        <SettingsSelectRow<GeneralSettingsData["notificationMode"]>
          rowKey="notification-mode"
          label={<T>Notification mode</T>}
          ariaLabel={gt("Notification mode")}
          description={<T>Desktop alerts and sounds on this device.</T>}
          value={g.notificationMode}
          disabled={off}
          selectedLabel={
            g.notificationMode === "off"
              ? gt("Off")
              : g.notificationMode === "notifications"
                ? gt("System alerts")
                : g.notificationMode === "sound"
                  ? gt("Sound only")
                  : gt("Alerts and sound")
          }
          options={[
            ["off", <T key="off">Off</T>],
            ["notifications", <T key="notifications">System alerts</T>],
            ["sound", <T key="sound">Sound only</T>],
            ["notifications-and-sound", <T key="notifications-and-sound">Alerts and sound</T>],
          ]}
          onValueChange={(notificationMode) => onChangeGeneral?.({ notificationMode })}
        />
        {(g.notificationMode === "notifications" ||
          g.notificationMode === "notifications-and-sound") && <NotificationPermissionRow />}
        {sw(
          "inAppNotificationsEnabled",
          <T>In-app notifications</T>,
          <T>Show subtle banners inside the workspace for attention items.</T>,
        )}
        {p.sourceAlertsSlot && (
          <FormRow label={<T>Activity sources</T>} control={p.sourceAlertsSlot} />
        )}
        <SettingsSwitchRow
          label={<T>Quiet hours</T>}
          description={<T>Mute banners, sound, and system alerts. New items stay in the inbox.</T>}
          disabled={off}
          checked={Boolean(quiet)}
          onCheckedChange={(enabled) =>
            onChangeGeneral?.({
              notificationQuietHours: enabled ? { start: "22:00", end: "08:00" } : null,
            })
          }
        />
        {quiet && (
          <FormRow
            label={quiet.start === quiet.end ? <T>All day</T> : <T>Local time</T>}
            control={
              <div className="flex items-center gap-1.5">
                {(["start", "end"] as const).map((field) => (
                  <Input
                    key={field}
                    type="time"
                    nativeInput
                    size="compact"
                    disabled={off}
                    aria-label={field === "start" ? gt("Quiet hours start") : gt("Quiet hours end")}
                    value={quiet[field]}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      if (value)
                        onChangeGeneral?.({ notificationQuietHours: { ...quiet, [field]: value } });
                    }}
                  />
                ))}
              </div>
            }
          />
        )}
      </SettingsGroup>

      <SettingsGroup title={<T>Desktop & window safety</T>}>
        <SettingsSegmentedRow<GeneralSettingsData["confirmQuit"]>
          label={<T>Quit confirmation</T>}
          ariaLabel={gt("Quit confirmation")}
          value={g.confirmQuit}
          disabled={off}
          items={[
            ["direct", <T key="direct">Immediate</T>],
            ["hold", <T key="hold">Hold to quit</T>],
            ["double-click", <T key="double-click">Press twice</T>],
          ]}
          onValueChange={(confirmQuit) => onChangeGeneral?.({ confirmQuit })}
        />
        {sw("confirmTerminalClose", <T>Confirm before closing active terminals</T>)}
      </SettingsGroup>

      {hostReady ? (
        <SettingsDisclosure summary={<T>Power and background work</T>}>
          <InsetGroup>
            {sw(
              "keepAwakeWhileAgentsWork",
              <T>Keep host awake while agents work</T>,
              <T>Prevents idle system sleep while a turn or worker is running.</T>,
            )}
          </InsetGroup>
        </SettingsDisclosure>
      ) : null}
      <VoiceSettingsSection
        title={
          <SettingsJumpTarget id="voice-dictation">
            <T>Voice &amp; dictation</T>
          </SettingsJumpTarget>
        }
        devices={p.devices}
        environmentId={p.environmentId}
        environmentLabel={p.environmentLabel}
        onToggleSpeech={p.onToggleSpeech}
        onChangeSpeechSettings={p.onChangeSpeechSettings}
      />
    </>
  );
}
