import { T, useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import {
  DEFAULT_GENERAL,
  type GeneralSettingsData,
  type SettingsSurfaceProps,
} from "./settingsTypes";

const modKey = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/iu.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`)
    ? "⌘"
    : "Ctrl";

export function GeneralSettingsSection({
  locale,
  onLocaleChange,
  general: provided,
  onChangeGeneral,
}: Pick<SettingsSurfaceProps, "locale" | "onLocaleChange" | "general" | "onChangeGeneral">) {
  const gt = useGT();
  const currentLocale = useLocale();
  const g = provided ?? DEFAULT_GENERAL;
  const resolvedLocale: "zh" | "en" = locale ?? (currentLocale.startsWith("zh") ? "zh" : "en");
  const toolVisibility: GeneralSettingsData["toolCallVisibility"] =
    g.toolCallVisibility === "zen" ? "hideAll" : g.toolCallVisibility;
  const off = !onChangeGeneral;
  const hostReady = g.hostAccess !== "pending";
  const hostOff = off || !hostReady || g.hostAccess === "readOnly";

  const sw = (
    k:
      | "promptSuggestionsEnabled"
      | "inAppNotificationsEnabled"
      | "confirmTerminalClose"
      | "keepAwakeWhileAgentsWork",
    label: ReactNode,
    description: ReactNode,
  ) => (
    <SettingsSwitchRow
      label={label}
      description={description}
      disabled={
        k === "promptSuggestionsEnabled" || k === "keepAwakeWhileAgentsWork" ? hostOff : off
      }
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
          description={<T>Applies across menus, settings, and workspace chrome.</T>}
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
          description={<T>Choose which key combination submits a message from the composer.</T>}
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
      </SettingsGroup>

      <SettingsGroup title={<T>Work location</T>}>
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
              ? gt("Reply display and prompt suggestions are read-only on this host.")
              : undefined
        }
      >
        {hostReady ? (
          <SettingsSegmentedRow<GeneralSettingsData["responseStreamingMode"]>
            label={<T>Reply display</T>}
            ariaLabel={gt("Reply display")}
            description={<T>Read long replies as paragraphs arrive or wait for the full reply.</T>}
            value={g.responseStreamingMode}
            optimistic={false}
            disabled={hostOff}
            items={[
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
          description={<T>Control how much tool activity stays visible in the conversation.</T>}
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
        {hostReady &&
          sw(
            "promptSuggestionsEnabled",
            <T>Prompt suggestions</T>,
            <T>Suggest likely follow-up prompts after completed turns.</T>,
          )}
      </SettingsGroup>

      <SettingsGroup title={<T>Notifications</T>}>
        <SettingsSelectRow<GeneralSettingsData["notificationMode"]>
          rowKey="notification-mode"
          label={<T>Notification mode</T>}
          ariaLabel={gt("Notification mode")}
          description={<T>Controls desktop alerts and sound when a turn needs your attention.</T>}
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
        {sw(
          "inAppNotificationsEnabled",
          <T>In-app notifications</T>,
          <T>Show subtle banners inside the workspace for attention items.</T>,
        )}
      </SettingsGroup>

      <SettingsGroup title={<T>Desktop & window safety</T>}>
        <SettingsSegmentedRow<GeneralSettingsData["confirmQuit"]>
          label={<T>Quit confirmation</T>}
          ariaLabel={gt("Quit confirmation")}
          description={<T>Prevent accidentally closing the desktop window during active work.</T>}
          value={g.confirmQuit}
          disabled={off}
          items={[
            ["direct", <T key="direct">Immediate</T>],
            ["hold", <T key="hold">Hold to quit</T>],
            ["double-click", <T key="double-click">Press twice</T>],
          ]}
          onValueChange={(confirmQuit) => onChangeGeneral?.({ confirmQuit })}
        />
        {sw(
          "confirmTerminalClose",
          <T>Confirm before closing active terminals</T>,
          <T>Ask for confirmation when closing a running terminal session.</T>,
        )}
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
    </>
  );
}
