import { T, useGT } from "gt-react";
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
import { Minus, Palette, Plus } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import type { ExodusThemeId } from "~/ui/theme";
import {
  SETTINGS_THEME_IDS,
  type AppearanceSectionProps,
  type ChatWidthPreference,
  type CustomExodusTheme,
  type DiffColorSchemePreference,
  type DiffLayoutPreference,
  type TimestampFormatPreference,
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

function FontSizeStepper({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly onChange: (next: number) => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="settings-stepper" aria-label={label}>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={disabled || value <= min}
        aria-label={gt("Decrease {label}", { label })}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        <Minus size={12} weight="regular" aria-hidden="true" />
      </Button>
      <span data-slot="settings-mono-value">{`${value}px`}</span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        disabled={disabled || value >= max}
        aria-label={gt("Increase {label}", { label })}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        <Plus size={12} weight="regular" aria-hidden="true" />
      </Button>
    </div>
  );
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
  onChangeAppearancePreference,
  effortDisplay,
  onEffortDisplayChange,
}: AppearanceSectionProps) {
  const gt = useGT();
  const motionSwitchId = useId();
  const mathSwitchId = useId();
  const wordWrapSwitchId = useId();
  const diffWhitespaceSwitchId = useId();
  const themeGroupName = useId();

  const [localCustomThemes, setLocalCustomThemes] = useState<ReadonlyArray<CustomExodusTheme>>([]);
  const [localActiveCustomId, setLocalActiveCustomId] = useState<string | null>(null);
  // Keep last draft alive across close so ThemeEditorDrawer can animate out cleanly via AnimatePresence.
  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly draft: CustomExodusTheme;
    readonly isEditingExisting: boolean;
  } | null>(null);

  const customThemes = controlledCustomThemes ?? localCustomThemes;
  const activeCustomThemeId =
    controlledActiveCustomThemeId !== undefined
      ? controlledActiveCustomThemeId
      : localActiveCustomId;

  const activeCustomTheme = customThemes.find((item) => item.id === activeCustomThemeId) ?? null;

  const showEffortDisplay = effortDisplay !== undefined || onEffortDisplayChange !== undefined;
  const showExtendedLayout =
    appearance.chatWidth !== undefined ||
    appearance.timestampFormat !== undefined ||
    appearance.mathRenderingEnabled !== undefined ||
    onChangeAppearancePreference !== undefined;
  const showCodeAndDiff =
    appearance.fontSizeCode !== undefined ||
    appearance.fontSizeTerminal !== undefined ||
    appearance.wordWrap !== undefined ||
    appearance.diffLayout !== undefined ||
    appearance.diffColorScheme !== undefined ||
    appearance.diffIgnoreWhitespace !== undefined ||
    onChangeAppearancePreference !== undefined;

  const scaleItems: ReadonlyArray<SegmentedControlItem<TypographyScale>> = [
    { id: "compact", label: <T>Compact</T> },
    { id: "default", label: <T>Standard</T> },
    { id: "comfortable", label: <T>Comfortable</T> },
  ];

  const chatWidthItems: ReadonlyArray<SegmentedControlItem<ChatWidthPreference>> = [
    { id: "comfortable", label: <T>Reading</T>, disabled: !onChangeAppearancePreference },
    { id: "wide", label: <T>Wide</T>, disabled: !onChangeAppearancePreference },
    { id: "full", label: <T>Full</T>, disabled: !onChangeAppearancePreference },
  ];

  const timestampItems: ReadonlyArray<SegmentedControlItem<TimestampFormatPreference>> = [
    { id: "locale", label: <T>Relative</T>, disabled: !onChangeAppearancePreference },
    { id: "12-hour", label: <T>12h</T>, disabled: !onChangeAppearancePreference },
    { id: "24-hour", label: <T>24h</T>, disabled: !onChangeAppearancePreference },
  ];

  const diffLayoutItems: ReadonlyArray<SegmentedControlItem<DiffLayoutPreference>> = [
    { id: "stacked", label: <T>Unified</T>, disabled: !onChangeAppearancePreference },
    { id: "split", label: <T>Split</T>, disabled: !onChangeAppearancePreference },
  ];

  const diffColorItems: ReadonlyArray<SegmentedControlItem<DiffColorSchemePreference>> = [
    { id: "red-green", label: <T>Red / Green</T>, disabled: !onChangeAppearancePreference },
    { id: "blue-orange", label: <T>Blue / Orange</T>, disabled: !onChangeAppearancePreference },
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
      open: true,
      draft,
      isEditingExisting: Boolean(activeCustomTheme),
    });
  };

  const handleOpenEditCustom = (theme: CustomExodusTheme) => {
    setEditorState({
      open: true,
      draft: createCustomThemeDraft(theme.basePreset, theme),
      isEditingExisting: true,
    });
  };

  const handleCancelEditor = () => {
    setEditorState((current) => (current ? { ...current, open: false } : null));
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
    setEditorState((current) => (current ? { ...current, open: false } : null));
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

      <FormSection title={<T>Typography & layout</T>}>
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
          {showExtendedLayout ? (
            <>
              <FormRow
                label={<T>Conversation width</T>}
                description={<T>Controls the reading measure of direct and room timelines.</T>}
                control={
                  <SegmentedControl
                    ariaLabel={gt("Conversation width")}
                    items={chatWidthItems}
                    value={appearance.chatWidth ?? "comfortable"}
                    onValueChange={(chatWidth) => onChangeAppearancePreference?.({ chatWidth })}
                  />
                }
              />
              <FormRow
                label={<T>Timestamp format</T>}
                control={
                  <SegmentedControl
                    ariaLabel={gt("Timestamp format")}
                    items={timestampItems}
                    value={appearance.timestampFormat ?? "locale"}
                    onValueChange={(timestampFormat) =>
                      onChangeAppearancePreference?.({ timestampFormat })
                    }
                  />
                }
              />
              <FormRow
                label={<T>Math rendering</T>}
                description={<T>Typeset TeX equations inside Markdown messages.</T>}
                htmlFor={mathSwitchId}
                control={
                  <Switch
                    id={mathSwitchId}
                    disabled={!onChangeAppearancePreference}
                    checked={Boolean(appearance.mathRenderingEnabled)}
                    onCheckedChange={(mathRenderingEnabled) =>
                      onChangeAppearancePreference?.({ mathRenderingEnabled })
                    }
                  />
                }
              />
            </>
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

      {showCodeAndDiff ? (
        <FormSection title={<T>Code & diff display</T>}>
          <InsetGroup>
            <FormRow
              label={<T>Code font size</T>}
              control={
                <FontSizeStepper
                  label={gt("Code font size")}
                  value={appearance.fontSizeCode ?? 13}
                  min={10}
                  max={18}
                  disabled={!onChangeAppearancePreference}
                  onChange={(fontSizeCode) => onChangeAppearancePreference?.({ fontSizeCode })}
                />
              }
            />
            <FormRow
              label={<T>Terminal font size</T>}
              control={
                <FontSizeStepper
                  label={gt("Terminal font size")}
                  value={appearance.fontSizeTerminal ?? 12}
                  min={8}
                  max={20}
                  disabled={!onChangeAppearancePreference}
                  onChange={(fontSizeTerminal) =>
                    onChangeAppearancePreference?.({ fontSizeTerminal })
                  }
                />
              }
            />
            <FormRow
              label={<T>Word wrap</T>}
              description={<T>Wrap long lines in code blocks and file previews.</T>}
              htmlFor={wordWrapSwitchId}
              control={
                <Switch
                  id={wordWrapSwitchId}
                  disabled={!onChangeAppearancePreference}
                  checked={appearance.wordWrap ?? true}
                  onCheckedChange={(wordWrap) => onChangeAppearancePreference?.({ wordWrap })}
                />
              }
            />
            <FormRow
              label={<T>Diff layout</T>}
              control={
                <SegmentedControl
                  ariaLabel={gt("Diff layout")}
                  items={diffLayoutItems}
                  value={appearance.diffLayout ?? "stacked"}
                  onValueChange={(diffLayout) => onChangeAppearancePreference?.({ diffLayout })}
                />
              }
            />
            <FormRow
              label={<T>Diff color scheme</T>}
              control={
                <SegmentedControl
                  ariaLabel={gt("Diff color scheme")}
                  items={diffColorItems}
                  value={appearance.diffColorScheme ?? "red-green"}
                  onValueChange={(diffColorScheme) =>
                    onChangeAppearancePreference?.({ diffColorScheme })
                  }
                />
              }
            />
            <FormRow
              label={<T>Ignore whitespace in diffs</T>}
              description={<T>Hide indentation-only changes when reviewing patches.</T>}
              htmlFor={diffWhitespaceSwitchId}
              control={
                <Switch
                  id={diffWhitespaceSwitchId}
                  disabled={!onChangeAppearancePreference}
                  checked={appearance.diffIgnoreWhitespace ?? true}
                  onCheckedChange={(diffIgnoreWhitespace) =>
                    onChangeAppearancePreference?.({ diffIgnoreWhitespace })
                  }
                />
              }
            />
          </InsetGroup>
        </FormSection>
      ) : null}

      {editorState ? (
        <ThemeEditorDrawer
          open={editorState.open}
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
