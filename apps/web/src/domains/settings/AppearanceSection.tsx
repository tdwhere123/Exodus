import { T, useGT, useLocale } from "gt-react";
import { useId, useState } from "react";

import {
  applyCustomThemeTokens,
  createCustomThemeDraft,
  deriveExodusThemeTokens,
} from "~/appearance/themeEngine";
import { previewCustomExodusThemeDom } from "~/appearance/themeRuntime";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Palette } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import type { ExodusThemeId } from "~/ui/theme";
import {
  SETTINGS_THEME_IDS,
  type AppearanceSectionProps,
  type CustomExodusTheme,
  type TypographyScale,
} from "./settingsTypes";
import { ThemeEditorDrawer } from "./theme-editor/ThemeEditorDrawer";
import { ThemeWireframeCard } from "./theme-editor/ThemeWireframeCard";
import "./settings.css";

export type { AppearanceSectionProps } from "./settingsTypes";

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

export function AppearanceSection({
  appearance,
  onChangeTheme,
  customThemes: controlledCustomThemes,
  activeCustomThemeId: controlledActiveCustomThemeId,
  onSelectCustomTheme,
  onSaveCustomTheme,
  onDeleteCustomTheme,
  onChangeTypographyScale,
  onToggleReducedMotion,
  locale,
  onLocaleChange,
  effortDisplay,
  onEffortDisplayChange,
}: AppearanceSectionProps) {
  const gt = useGT();
  const currentLocale = useLocale();
  const motionSwitchId = useId();
  const themeGroupName = useId();

  const [localCustomThemes, setLocalCustomThemes] = useState<ReadonlyArray<CustomExodusTheme>>([]);
  const [localActiveCustomId, setLocalActiveCustomId] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<{
    readonly draft: CustomExodusTheme;
    readonly isEditingExisting: boolean;
  } | null>(null);

  const customThemes = controlledCustomThemes ?? localCustomThemes;
  const activeCustomThemeId =
    controlledActiveCustomThemeId !== undefined
      ? controlledActiveCustomThemeId
      : localActiveCustomId;

  const activeCustomTheme = customThemes.find((item) => item.id === activeCustomThemeId) ?? null;

  const showLocale = locale !== undefined || onLocaleChange !== undefined;
  const showEffortDisplay = effortDisplay !== undefined || onEffortDisplayChange !== undefined;
  const scaleItems: ReadonlyArray<SegmentedControlItem<TypographyScale>> = [
    { id: "compact", label: <T>Compact</T> },
    { id: "default", label: <T>Standard</T> },
    { id: "comfortable", label: <T>Comfortable</T> },
  ];

  const restoreActiveThemePreview = (
    nextActiveCustom: CustomExodusTheme | null = activeCustomTheme,
  ) => {
    previewCustomExodusThemeDom(nextActiveCustom, appearance.theme);
  };

  const handleSelectPreset = (preset: ExodusThemeId) => {
    if (controlledActiveCustomThemeId === undefined) {
      applyCustomThemeTokens(null);
      setLocalActiveCustomId(null);
    }
    if (onChangeTheme) {
      onChangeTheme(preset);
      return;
    }
    applyCustomThemeTokens(null);
    onSelectCustomTheme?.(null);
  };

  const handleSelectCustom = (theme: CustomExodusTheme) => {
    if (controlledActiveCustomThemeId === undefined) {
      setLocalActiveCustomId(theme.id);
    }
    if (onSelectCustomTheme) {
      onSelectCustomTheme(theme.id);
      return;
    }
    onChangeTheme?.(theme.basePreset);
    applyCustomThemeTokens(deriveExodusThemeTokens(theme), theme.customCss);
  };

  const handleOpenCreateEditor = () => {
    const draft = activeCustomTheme
      ? createCustomThemeDraft(activeCustomTheme.basePreset, activeCustomTheme)
      : createCustomThemeDraft(appearance.theme);
    setEditorState({
      draft,
      isEditingExisting: Boolean(activeCustomTheme),
    });
  };

  const handleOpenEditCustom = (theme: CustomExodusTheme) => {
    setEditorState({
      draft: createCustomThemeDraft(theme.basePreset, theme),
      isEditingExisting: true,
    });
  };

  const handleCancelEditor = () => {
    setEditorState(null);
    restoreActiveThemePreview();
  };

  const handleSaveEditor = (savedTheme: CustomExodusTheme) => {
    if (controlledCustomThemes === undefined) {
      setLocalCustomThemes((current) => {
        const exists = current.some((item) => item.id === savedTheme.id);
        return exists
          ? current.map((item) => (item.id === savedTheme.id ? savedTheme : item))
          : [...current, savedTheme];
      });
    }
    if (controlledActiveCustomThemeId === undefined) {
      setLocalActiveCustomId(savedTheme.id);
    }
    if (onSaveCustomTheme) {
      onSaveCustomTheme(savedTheme);
    } else {
      onChangeTheme?.(savedTheme.basePreset);
      applyCustomThemeTokens(deriveExodusThemeTokens(savedTheme), savedTheme.customCss);
      onSelectCustomTheme?.(savedTheme.id);
    }
    setEditorState(null);
  };

  const handleDeleteCustom = (theme: CustomExodusTheme) => {
    if (controlledCustomThemes === undefined) {
      setLocalCustomThemes((current) => current.filter((item) => item.id !== theme.id));
    }
    if (onDeleteCustomTheme) {
      onDeleteCustomTheme(theme.id);
      return;
    }
    if (activeCustomThemeId === theme.id) {
      applyCustomThemeTokens(null);
      if (controlledActiveCustomThemeId === undefined) {
        setLocalActiveCustomId(null);
      }
      onSelectCustomTheme?.(null);
      onChangeTheme?.(theme.basePreset);
    }
  };

  return (
    <>
      <FormSection
        title={<T>Theme</T>}
        action={
          <Button size="xs" variant="secondary" onClick={handleOpenCreateEditor}>
            <Palette size={13} weight="regular" aria-hidden="true" />
            <T>Customize theme</T>
          </Button>
        }
      >
        <InsetGroup>
          <FormRow
            label={<T>Color theme</T>}
            layout="stacked"
            control={
              <div role="radiogroup" aria-label={gt("Color theme")} data-slot="settings-theme-grid">
                {SETTINGS_THEME_IDS.map((theme) => (
                  <ThemeWireframeCard
                    key={theme}
                    radioGroupName={themeGroupName}
                    label={resolveThemeName(theme, gt)}
                    presetId={theme}
                    selected={activeCustomThemeId === null && appearance.theme === theme}
                    disabled={!onChangeTheme && customThemes.length === 0}
                    onSelect={() => handleSelectPreset(theme)}
                  />
                ))}
                {customThemes.map((customTheme) => (
                  <ThemeWireframeCard
                    key={customTheme.id}
                    radioGroupName={themeGroupName}
                    label={customTheme.name}
                    customTheme={customTheme}
                    selected={activeCustomThemeId === customTheme.id}
                    onSelect={() => handleSelectCustom(customTheme)}
                    onEdit={() => handleOpenEditCustom(customTheme)}
                    onDelete={() => handleDeleteCustom(customTheme)}
                  />
                ))}
              </div>
            }
          />
        </InsetGroup>
      </FormSection>
      {showLocale || showEffortDisplay ? (
        <FormSection title={<T>Interface preferences</T>}>
          <InsetGroup>
            {showLocale ? (
              <FormRow
                label={<T>UI language</T>}
                control={
                  <SegmentedControl
                    ariaLabel={gt("UI language")}
                    items={[
                      // oxlint-disable-next-line exodus/no-untranslated-copy -- show the language's native name in every locale
                      { id: "zh", label: "中文", disabled: !onLocaleChange },
                      // oxlint-disable-next-line exodus/no-untranslated-copy -- show the language's native name in every locale
                      { id: "en", label: "English", disabled: !onLocaleChange },
                    ]}
                    value={locale ?? (currentLocale.startsWith("zh") ? "zh" : "en")}
                    onValueChange={(next) => onLocaleChange?.(next)}
                  />
                }
              />
            ) : null}
            {showEffortDisplay ? (
              <FormRow
                label={<T>Reasoning effort display</T>}
                control={
                  <SegmentedControl
                    ariaLabel={gt("Reasoning effort display")}
                    items={[
                      {
                        id: "label",
                        label: <T>English label</T>,
                        disabled: !onEffortDisplayChange,
                      },
                      { id: "dots", label: <T>Adaptive dots</T>, disabled: !onEffortDisplayChange },
                    ]}
                    value={effortDisplay ?? "label"}
                    onValueChange={(next) => onEffortDisplayChange?.(next)}
                  />
                }
              />
            ) : null}
          </InsetGroup>
        </FormSection>
      ) : null}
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

      {editorState ? (
        <ThemeEditorDrawer
          open
          initialTheme={editorState.draft}
          isEditingExisting={editorState.isEditingExisting}
          onRestorePreview={() => restoreActiveThemePreview()}
          onCancel={handleCancelEditor}
          onSave={handleSaveEditor}
        />
      ) : null}
    </>
  );
}
