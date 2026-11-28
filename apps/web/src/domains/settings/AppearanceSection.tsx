import { T, useGT } from "gt-react";
import { useId } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Check } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Switch } from "~/ui/primitives/switch";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import {
  SETTINGS_THEME_IDS,
  type AppearanceSettingsData,
  type TypographyScale,
} from "./settingsTypes";
import "./settings.css";

export interface AppearanceSectionProps {
  readonly appearance: AppearanceSettingsData;
  readonly onChangeTheme?: ((theme: ExodusThemeId) => void) | undefined;
  readonly onChangeTypographyScale?: (scale: TypographyScale) => void;
  readonly onToggleReducedMotion?: (reducedMotion: boolean) => void;
}

function resolveThemeName(theme: ExodusThemeId, gt: ReturnType<typeof useGT>): string {
  switch (theme) {
    case "ember":
      return gt("Ember");
    case "grove":
      return gt("Grove");
    case "ocean":
      return gt("Ocean");
    case "dark":
      return gt("Dark");
  }
}

function ThemePicker({
  appearance,
  onChangeTheme,
}: Pick<AppearanceSectionProps, "appearance" | "onChangeTheme">) {
  const gt = useGT();
  const name = useId();
  return (
    <div role="radiogroup" aria-label={gt("Color theme")} data-slot="settings-theme-grid">
      {SETTINGS_THEME_IDS.map((theme) => (
        <label key={theme} data-slot="settings-theme-chip">
          <input
            type="radio"
            name={name}
            checked={appearance.theme === theme}
            disabled={!onChangeTheme}
            onChange={() => onChangeTheme?.(theme)}
          />
          <span
            {...resolveExodusThemeAttributes(theme)}
            data-slot="settings-theme-swatch"
            aria-hidden="true"
          />
          <span>{resolveThemeName(theme, gt)}</span>
          {appearance.theme === theme && (
            <Check size={14} weight="regular" aria-hidden="true" data-slot="settings-theme-check" />
          )}
        </label>
      ))}
    </div>
  );
}

export function AppearanceSection({
  appearance,
  onChangeTheme,
  onChangeTypographyScale,
  onToggleReducedMotion,
}: AppearanceSectionProps) {
  const gt = useGT();
  const motionSwitchId = useId();
  const scaleItems: ReadonlyArray<SegmentedControlItem<TypographyScale>> = [
    { id: "compact", label: <T>Compact</T> },
    { id: "default", label: <T>Standard</T> },
    { id: "comfortable", label: <T>Comfortable</T> },
  ];

  return (
    <>
      <FormSection title={<T>Theme</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Color theme</T>}
            layout="stacked"
            control={<ThemePicker appearance={appearance} onChangeTheme={onChangeTheme} />}
          />
        </InsetGroup>
      </FormSection>
      <FormSection title={<T>Typography & motion</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Text scale</T>}
            description={<T>Adjusts reading and control size across the workspace.</T>}
            control={
              onChangeTypographyScale ? (
                <SegmentedControl
                  ariaLabel={gt("Text scale")}
                  items={scaleItems}
                  value={appearance.typographyScale}
                  onValueChange={onChangeTypographyScale}
                />
              ) : (
                scaleItems.find((item) => item.id === appearance.typographyScale)?.label
              )
            }
          />
          <FormRow
            label={<T>Reduce motion</T>}
            description={<T>Turns off panel transitions and hover motion.</T>}
            htmlFor={motionSwitchId}
            control={
              <Switch
                id={motionSwitchId}
                disabled={!onToggleReducedMotion}
                checked={appearance.reducedMotion}
                onCheckedChange={onToggleReducedMotion}
              />
            }
          />
        </InsetGroup>
      </FormSection>
    </>
  );
}
