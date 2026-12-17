import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import { T, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { SlidersHorizontal } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import {
  defaultActivityAlertPreferencesStore,
  listActivityAlertSources,
  resolveActivityAlertIntensity,
} from "./activityAlertPreferences";
import type {
  ActivitySourceAlertPreferences,
  ActivitySourceAlertIntensity,
  ActivityAlertSourceOption,
} from "./activityTypes";
import "./activityAlerts.css";

export function ActivityAlertSettings({
  observation,
}: {
  readonly observation: ObservationProjectionState | undefined;
}) {
  const store = defaultActivityAlertPreferencesStore;
  const preferences = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const mode = useClientSettings((settings) => settings.notificationMode);
  const resolve = useMessages();
  return (
    <TooltipProvider delay={180}>
      <AlertIntensityPopover
        sources={listActivityAlertSources(observation, preferences, resolve)}
        alertPreferences={preferences}
        systemNotificationsEnabled={mode === "notifications" || mode === "notifications-and-sound"}
        defaultOpen={false}
        onChangeAlertIntensity={store.setIntensity}
        onResetAlertPreferences={store.resetAll}
      />
    </TooltipProvider>
  );
}

export function AlertIntensityPopover({
  sources,
  alertPreferences,
  systemNotificationsEnabled,
  onChangeAlertIntensity,
  onResetAlertPreferences,
  defaultOpen,
}: {
  readonly sources: readonly ActivityAlertSourceOption[];
  readonly alertPreferences: ActivitySourceAlertPreferences;
  readonly systemNotificationsEnabled?: boolean | undefined;
  readonly onChangeAlertIntensity:
    | ((sourceId: string, intensity: ActivitySourceAlertIntensity) => void)
    | undefined;
  readonly onResetAlertPreferences: (() => void) | undefined;
  readonly defaultOpen: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultOpen);
  const intensityOptions: ReadonlyArray<{
    readonly value: ActivitySourceAlertIntensity;
    readonly label: string;
  }> = [
    { value: "silent", label: gt("Silent (default)") },
    { value: "highlight", label: gt("Highlight") },
    { value: "system_notification", label: gt("System notification") },
  ];
  const hasCustomIntensity = sources.some(
    (source) => resolveActivityAlertIntensity(alertPreferences, source.sourceId) !== "silent",
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  aria-label={gt("Alert preferences")}
                  data-slot="activity-alert-trigger"
                  size="compact"
                  variant="secondary"
                />
              }
            />
          }
        >
          <SlidersHorizontal aria-hidden="true" size={14} />
          <T>Alerts</T>
        </TooltipTrigger>
        <TooltipPopup>
          <T>Configure per-source alert intensity</T>
        </TooltipPopup>
      </Tooltip>

      <PopoverPopup align="end" side="bottom" width="lg" aria-label={gt("Source alert intensity")}>
        <div data-slot="activity-alert-popover">
          <div data-slot="activity-alert-popover-header">
            <PopoverTitle>
              <T>Source alert intensity</T>
            </PopoverTitle>
            {hasCustomIntensity && onResetAlertPreferences ? (
              <Button onClick={onResetAlertPreferences} size="compact" variant="ghost-muted">
                <T>Reset to silent</T>
              </Button>
            ) : null}
          </div>
          <p data-slot="activity-alert-popover-description">
            {systemNotificationsEnabled === false ? (
              <T>
                System alerts are off on this device. Your choices will apply when you enable them
                in General.
              </T>
            ) : (
              <T>
                Every source defaults to silent. System notifications stay off unless enabled per
                source.
              </T>
            )}
          </p>
          <div data-slot="activity-alert-source-list">
            {sources.map((source) => {
              const value = resolveActivityAlertIntensity(alertPreferences, source.sourceId);
              return (
                <div data-slot="activity-alert-source-row" key={source.sourceId}>
                  <span data-slot="activity-alert-source-label">{source.label}</span>
                  <div data-slot="activity-alert-source-control">
                    <Select<ActivitySourceAlertIntensity>
                      disabled={!onChangeAlertIntensity}
                      items={[...intensityOptions]}
                      onValueChange={(nextValue) => {
                        if (nextValue !== null) {
                          onChangeAlertIntensity?.(source.sourceId, nextValue);
                        }
                      }}
                      value={value}
                    >
                      <SelectTrigger
                        aria-label={gt("Alert intensity for {source}", { source: source.label })}
                        size="compact"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {intensityOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
