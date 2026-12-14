import { DeskPalettePicker } from "./theme-editor/DeskPalettePicker";
import { DeskTypography } from "./theme-editor/DeskTypography";
import { defaultTypography } from "~/appearance/deskTypography";
import {
  DEFAULT_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
} from "@exodus/contracts/host";
import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import {
  applyCustomThemeTokens,
  createCustomThemeDraft,
  deriveExodusThemeTokens,
} from "~/appearance/themeEngine";
import { previewCustomExodusThemeDom } from "~/appearance/themeRuntime";
import { FormRow } from "~/ui/form/FormRow";
import { Palette } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { EXODUS_THEME_IDS, type ExodusThemeId } from "~/ui/theme";
import {
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSliderRow,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import type { CustomExodusTheme, SettingsSurfaceProps, TypographyScale } from "./settingsTypes";
import { ThemeEditorDrawer } from "./theme-editor/ThemeEditorDrawer";
import { ThemePaletteCard } from "./theme-editor/ThemePaletteCard";
import "./settings.css";

export function AppearanceSection(
  p: Pick<
    SettingsSurfaceProps,
    | "appearance"
    | "onChangeTheme"
    | "customThemes"
    | "activeCustomThemeId"
    | "onSelectCustomTheme"
    | "onSaveCustomTheme"
    | "onDeleteCustomTheme"
    | "onChangeTypographyScale"
    | "appearanceSlot"
    | "locale"
    | "deskPalette"
    | "onToggleReducedMotion"
    | "onChangeAppearancePreference"
    | "effortDisplay"
    | "onEffortDisplayChange"
  >,
) {
  const gt = useGT();
  const groupName = useId();
  const [localThemes, setLocalThemes] = useState<ReadonlyArray<CustomExodusTheme>>([]);
  const [localActiveId, setLocalActiveId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{
    open: boolean;
    draft: CustomExodusTheme;
    editing: boolean;
  } | null>(null);

  const a = p.appearance;
  const themes = p.customThemes ?? localThemes;
  const activeId = p.activeCustomThemeId !== undefined ? p.activeCustomThemeId : localActiveId;
  const activeTheme = themes.find((t) => t.id === activeId) ?? null;
  const themeNames: Record<ExodusThemeId, string> = {
    ember: gt("Ember"),
    grove: gt("Celadon"),
    ocean: gt("Ocean"),
    dark: gt("Nightfall"),
  };
  const scaleOpts: ReadonlyArray<readonly [TypographyScale, ReactNode]> = [
    ["compact", <T key="compact">Compact</T>],
    ["default", <T key="default">Standard</T>],
    ["comfortable", <T key="comfortable">Comfortable</T>],
  ];
  const prefOff = !p.onChangeAppearancePreference;
  const showExt =
    a.chatWidth !== undefined ||
    a.timestampFormat !== undefined ||
    a.mathRenderingEnabled !== undefined ||
    !prefOff;
  const showCode =
    a.fontSizeCode !== undefined ||
    a.fontSizeTerminal !== undefined ||
    a.wordWrap !== undefined ||
    a.diffLayout !== undefined ||
    a.diffColorScheme !== undefined ||
    a.diffIgnoreWhitespace !== undefined ||
    !prefOff;
  const restorePreview = (next: CustomExodusTheme | null = activeTheme) =>
    previewCustomExodusThemeDom(next, a.theme);

  const selectPreset = (preset: ExodusThemeId) => {
    if (p.activeCustomThemeId === undefined) {
      applyCustomThemeTokens(null);
      setLocalActiveId(null);
    }
    if (p.onChangeTheme) return p.onChangeTheme(preset);
    applyCustomThemeTokens(null);
    p.onSelectCustomTheme?.(null);
  };
  const selectCustom = (t: CustomExodusTheme) => {
    if (p.activeCustomThemeId === undefined) setLocalActiveId(t.id);
    if (p.onSelectCustomTheme) return p.onSelectCustomTheme(t.id);
    p.onChangeTheme?.(t.basePreset);
    applyCustomThemeTokens(deriveExodusThemeTokens(t), t.customCss);
  };
  const saveEditor = (t: CustomExodusTheme) => {
    if (p.customThemes === undefined)
      setLocalThemes((c) =>
        c.some((x) => x.id === t.id) ? c.map((x) => (x.id === t.id ? t : x)) : [...c, t],
      );
    if (p.activeCustomThemeId === undefined) setLocalActiveId(t.id);
    if (p.onSaveCustomTheme) p.onSaveCustomTheme(t);
    else {
      p.onChangeTheme?.(t.basePreset);
      applyCustomThemeTokens(deriveExodusThemeTokens(t), t.customCss);
      p.onSelectCustomTheme?.(t.id);
    }
    setEditor((c) => (c ? { ...c, open: false } : null));
  };
  const deleteCustom = (t: CustomExodusTheme) => {
    if (p.customThemes === undefined) setLocalThemes((c) => c.filter((x) => x.id !== t.id));
    if (p.onDeleteCustomTheme) return p.onDeleteCustomTheme(t.id);
    if (activeId === t.id) {
      applyCustomThemeTokens(null);
      if (p.activeCustomThemeId === undefined) setLocalActiveId(null);
      p.onSelectCustomTheme?.(null);
      p.onChangeTheme?.(t.basePreset);
    }
  };
  const openEditor = (base?: CustomExodusTheme | null) =>
    setEditor({
      open: true,
      draft: base ? createCustomThemeDraft(base.basePreset, base) : createCustomThemeDraft(a.theme),
      editing: Boolean(base),
    });

  return (
    <>
      {p.deskPalette && <DeskPalettePicker locale={p.locale ?? "en"} {...p.deskPalette} />}
      {p.appearanceSlot ??
        ((!p.deskPalette || themes.length > 0) && (
          <SettingsGroup
            title={<T>Theme</T>}
            action={
              <Button size="xs" variant="secondary" onClick={() => openEditor(activeTheme)}>
                <Palette size={13} weight="regular" aria-hidden="true" />
                <T>Customize theme</T>
              </Button>
            }
          >
            <FormRow
              label={<T>Color theme</T>}
              layout="stacked"
              control={
                <div
                  role="radiogroup"
                  aria-label={gt("Color theme")}
                  data-slot="settings-theme-grid"
                >
                  {!p.deskPalette &&
                    EXODUS_THEME_IDS.map((theme) => (
                      <ThemePaletteCard
                        key={theme}
                        radioGroupName={groupName}
                        label={themeNames[theme]}
                        presetId={theme}
                        selected={activeId === null && a.theme === theme}
                        disabled={!p.onChangeTheme && themes.length === 0}
                        onSelect={() => selectPreset(theme)}
                      />
                    ))}
                  {themes.map((ct) => (
                    <ThemePaletteCard
                      key={ct.id}
                      radioGroupName={groupName}
                      label={ct.name}
                      customTheme={ct}
                      selected={activeId === ct.id}
                      onSelect={() => selectCustom(ct)}
                      onEdit={() => openEditor(ct)}
                      onDelete={() => deleteCustom(ct)}
                    />
                  ))}
                </div>
              }
            />
          </SettingsGroup>
        ))}
      {p.deskPalette && (
        <DeskTypography
          locale={p.locale ?? "en"}
          values={{
            ui: {
              family: fontOption(a.fontFamilySans, "misans"),
              size: a.fontSizeInterface ?? defaultTypography.ui.size,
            },
            code: {
              family: fontOption(a.fontFamilyCode, "jetbrains"),
              size: a.fontSizeCode ?? defaultTypography.code.size,
            },
            weight: a.readingWeight ?? "regular",
            spacing: a.readingSpacing ?? "standard",
            wrap: a.wordWrap ?? true,
          }}
          update={({ ui, code, weight, spacing, wrap }) =>
            p.onChangeAppearancePreference?.({
              ...(ui
                ? {
                    fontFamilySans: fontPreference(ui.family, "system-ui"),
                    fontSizeInterface: ui.size,
                  }
                : {}),
              ...(code
                ? {
                    fontFamilyCode: fontPreference(code.family, "ui-monospace"),
                    fontSizeCode: code.size,
                  }
                : {}),
              readingWeight: weight,
              readingSpacing: spacing,
              wordWrap: wrap,
            })
          }
        />
      )}
      <SettingsGroup
        title={p.appearanceSlot || p.deskPalette ? gt("Interaction") : <T>Typography & layout</T>}
      >
        {!p.deskPalette &&
          !p.appearanceSlot &&
          (a.fontSizeInterface !== undefined ? (
            <SettingsSliderRow
              label={<T>Interface font size</T>}
              ariaLabel={gt("Interface font size")}
              decreaseLabel={gt("Decrease {label}", { label: gt("Interface font size") })}
              increaseLabel={gt("Increase {label}", { label: gt("Interface font size") })}
              value={a.fontSizeInterface}
              min={MIN_INTERFACE_FONT_SIZE}
              max={MAX_INTERFACE_FONT_SIZE}
              unit="px"
              disabled={prefOff}
              onValueChange={(fontSizeInterface) =>
                p.onChangeAppearancePreference?.({ fontSizeInterface })
              }
            />
          ) : p.onChangeTypographyScale ? (
            <SettingsSegmentedRow
              label={<T>Text scale</T>}
              ariaLabel={gt("Text scale")}
              description={<T>Adjusts reading and control size across the workspace.</T>}
              items={scaleOpts}
              value={a.typographyScale}
              onValueChange={p.onChangeTypographyScale}
            />
          ) : (
            <FormRow
              label={<T>Text scale</T>}
              description={<T>Adjusts reading and control size across the workspace.</T>}
              control={scaleOpts.find(([id]) => id === a.typographyScale)?.[1]}
            />
          ))}
        {showExt ? (
          <>
            <SettingsSegmentedRow
              label={<T>Conversation width</T>}
              ariaLabel={gt("Conversation width")}
              description={<T>Controls the reading measure of direct and room timelines.</T>}
              disabled={prefOff}
              items={[
                ["comfortable", <T key="comfortable">Reading</T>],
                ["wide", <T key="wide">Wide</T>],
                ["full", <T key="full">Full</T>],
              ]}
              value={a.chatWidth ?? "comfortable"}
              onValueChange={(chatWidth) => p.onChangeAppearancePreference?.({ chatWidth })}
            />
            <SettingsSegmentedRow
              label={<T>Timestamp format</T>}
              ariaLabel={gt("Timestamp format")}
              disabled={prefOff}
              items={[
                ["locale", <T key="locale">Relative</T>],
                ["12-hour", <T key="12-hour">12h</T>],
                ["24-hour", <T key="24-hour">24h</T>],
              ]}
              value={a.timestampFormat ?? "locale"}
              onValueChange={(timestampFormat) =>
                p.onChangeAppearancePreference?.({ timestampFormat })
              }
            />
            <SettingsSwitchRow
              label={<T>Math rendering</T>}
              description={<T>Typeset TeX equations inside Markdown messages.</T>}
              disabled={prefOff}
              checked={Boolean(a.mathRenderingEnabled)}
              onCheckedChange={(mathRenderingEnabled) =>
                p.onChangeAppearancePreference?.({ mathRenderingEnabled })
              }
            />
          </>
        ) : null}
        {p.effortDisplay !== undefined || p.onEffortDisplayChange !== undefined ? (
          <SettingsSegmentedRow<"label" | "dots">
            label={<T>Reasoning effort display</T>}
            ariaLabel={gt("Reasoning effort display")}
            disabled={!p.onEffortDisplayChange}
            items={[
              ["label", <T key="label">English label</T>],
              ["dots", <T key="dots">Adaptive dots</T>],
            ]}
            value={p.effortDisplay ?? "label"}
            onValueChange={(v) => p.onEffortDisplayChange?.(v)}
          />
        ) : null}
        <SettingsSwitchRow
          rowKey="reduce-motion"
          label={<T>Reduce motion</T>}
          description={<T>Turns off panel transitions and hover motion.</T>}
          disabled={!p.onToggleReducedMotion}
          checked={a.reducedMotion}
          onCheckedChange={(v) => p.onToggleReducedMotion?.(v)}
        />
      </SettingsGroup>

      {showCode ? (
        <SettingsGroup title={<T>Code & diff display</T>}>
          {!p.deskPalette && (
            <SettingsSliderRow
              label={<T>Code font size</T>}
              ariaLabel={gt("Code font size")}
              decreaseLabel={gt("Decrease {label}", { label: gt("Code font size") })}
              increaseLabel={gt("Increase {label}", { label: gt("Code font size") })}
              value={a.fontSizeCode ?? DEFAULT_CODE_FONT_SIZE}
              min={10}
              max={18}
              unit="px"
              disabled={prefOff}
              onValueChange={(fontSizeCode) => p.onChangeAppearancePreference?.({ fontSizeCode })}
            />
          )}
          <SettingsSliderRow
            label={<T>Terminal font size</T>}
            ariaLabel={gt("Terminal font size")}
            decreaseLabel={gt("Decrease {label}", { label: gt("Terminal font size") })}
            increaseLabel={gt("Increase {label}", { label: gt("Terminal font size") })}
            value={a.fontSizeTerminal ?? 12}
            min={8}
            max={20}
            unit="px"
            disabled={prefOff}
            onValueChange={(fontSizeTerminal) =>
              p.onChangeAppearancePreference?.({ fontSizeTerminal })
            }
          />
          {!p.deskPalette && (
            <SettingsSwitchRow
              label={<T>Word wrap</T>}
              description={<T>Wrap long lines in code blocks and file previews.</T>}
              disabled={prefOff}
              checked={a.wordWrap ?? true}
              onCheckedChange={(wordWrap) => p.onChangeAppearancePreference?.({ wordWrap })}
            />
          )}
          <SettingsSegmentedRow
            label={<T>Diff layout</T>}
            ariaLabel={gt("Diff layout")}
            disabled={prefOff}
            items={[
              ["stacked", <T key="stacked">Unified</T>],
              ["split", <T key="split">Split</T>],
            ]}
            value={a.diffLayout ?? "stacked"}
            onValueChange={(diffLayout) => p.onChangeAppearancePreference?.({ diffLayout })}
          />
          <SettingsSegmentedRow
            label={<T>Diff color scheme</T>}
            ariaLabel={gt("Diff color scheme")}
            disabled={prefOff}
            items={[
              ["red-green", <T key="red-green">Red / Green</T>],
              ["blue-orange", <T key="blue-orange">Blue / Orange</T>],
            ]}
            value={a.diffColorScheme ?? "red-green"}
            onValueChange={(diffColorScheme) =>
              p.onChangeAppearancePreference?.({ diffColorScheme })
            }
          />
          <SettingsSwitchRow
            label={<T>Ignore whitespace in diffs</T>}
            description={<T>Hide indentation-only changes when reviewing patches.</T>}
            disabled={prefOff}
            checked={a.diffIgnoreWhitespace ?? true}
            onCheckedChange={(diffIgnoreWhitespace) =>
              p.onChangeAppearancePreference?.({ diffIgnoreWhitespace })
            }
          />
        </SettingsGroup>
      ) : null}

      {editor ? (
        <ThemeEditorDrawer
          open={editor.open}
          initialTheme={editor.draft}
          isEditingExisting={editor.editing}
          onRestorePreview={() => restorePreview()}
          onCancel={() => {
            setEditor((c) => (c ? { ...c, open: false } : null));
            restorePreview();
          }}
          onSave={saveEditor}
        />
      ) : null}
    </>
  );
}

const interFamily = "Inter Variable";
function fontOption(family: string | undefined, fallback: string) {
  if (!family) return fallback;
  if (family === interFamily) return "inter";
  if (family === "system-ui" || family === "ui-monospace") return "system";
  return "installed:" + family;
}
function fontPreference(option: string, system: string) {
  if (option === "system") return system;
  if (option === "inter") return interFamily;
  return option.startsWith("installed:") ? option.slice(10) : "";
}
