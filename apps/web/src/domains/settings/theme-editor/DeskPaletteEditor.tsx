import { randomUUID } from "~/host/identity/clientIds";
import { applyAppearanceFontVariables } from "~/appearance/appearanceFonts";
import { typographyPreferences, type Typography } from "~/appearance/deskTypography";
import { DeskTypography } from "./DeskTypography";
import { useState } from "react";
import { SettingsSelect, SettingsSliderRow, SettingsSwitchRow } from "../fields/SettingsFields";
import { ColorPicker } from "~/ui/color-picker/ColorPicker";
import { CaretDown, DownloadSimple, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  exportPalette,
  portableTypography,
  readablePalette,
  safePaletteName,
  paletteLabel as pick,
  type PaletteLocale,
  maxNameLength,
  swatchProps,
  schemes,
  type CustomPalette,
  type DeskPalette,
  type Palette,
  type Scheme,
  type DeskColors,
} from "~/appearance/deskPalette";

export function downloadPalette(theme: CustomPalette) {
  const url = URL.createObjectURL(new Blob([exportPalette(theme)], { type: "application/json" }));
  Object.assign(document.createElement("a"), {
    href: url,
    download: `${theme.name}.exodus.json`,
  }).click();
  URL.revokeObjectURL(url);
}

const labels = {
  light: { zh: "浅色", en: "Light" },
  dark: { zh: "深色", en: "Dark" },
  tint: { zh: "底色", en: "Tint" },
  accent: { zh: "强调色", en: "Accent" },
};

export function DeskPaletteEditor({
  initial,
  current,
  locale,
  options,
  copyFrom,
  onSave,
  onCancel,
  onRemove,
}: Pick<DeskPalette, "onSave" | "onRemove"> & {
  initial: CustomPalette;
  current?: Typography | undefined;
  locale: PaletteLocale;
  options: readonly { id: Palette; name: string }[];
  copyFrom: (id?: Palette) => Record<Scheme, DeskColors> & { strength: number };
  onCancel: () => void;
}) {
  const [theme, setTheme] = useState(initial);
  const [source, setSource] = useState<Palette | "current">("current");
  const [deleting, setDeleting] = useState(false);
  const editing = options.some((o) => o.id === theme.id);
  const name = theme.name.trim();
  const [colorsOnly, setColorsOnly] = useState(false);
  const { light, dark, id } = theme;
  const result = colorsOnly ? { id, name, light, dark } : { ...theme, name };
  const lowContrast = !readablePalette(result);
  const strength = pick({ zh: "纸面材质强度", en: "Paper material strength" }, locale);
  const only = pick({ zh: "仅使用颜色", en: "Colors only" }, locale);
  const duplicate = options.some(
    (o) => o.id !== theme.id && o.name.toLowerCase() === name.toLowerCase(),
  );
  const valid = safePaletteName(name) && !duplicate && !lowContrast;
  const nameLabel = pick({ zh: "主题名称", en: "Theme name" }, locale);
  const cancel = pick({ zh: "取消", en: "Cancel" }, locale);
  return (
    <div data-palette-editor="">
      <div data-palette-fields="">
        <Input
          size="sm"
          aria-label={nameLabel}
          placeholder={nameLabel}
          maxLength={maxNameLength}
          value={theme.name}
          onChange={(event) => setTheme({ ...theme, name: event.currentTarget.value })}
        />
        {!initial.name && (
          <SettingsSelect<Palette | "current">
            size="sm"
            ariaLabel={pick({ zh: "基于主题", en: "Start from" }, locale)}
            options={[
              ["current", pick({ zh: "当前配色", en: "Current colors" }, locale)],
              ...options.map((o) => [o.id, o.name] as const),
            ]}
            value={source}
            onValueChange={(id) => {
              setSource(id);
              setTheme({ ...theme, ...copyFrom(id === "current" ? undefined : id) });
            }}
          />
        )}
      </div>
      <div data-palette-variants="">
        {schemes.map((scheme) => {
          const title = pick(labels[scheme], locale);
          const colors = theme[scheme];
          return (
            <div key={scheme} data-palette-variant="">
              <PaletteSample
                current={current}
                theme={result}
                scheme={scheme}
                title={title}
                locale={locale}
              />
              {(["tint", "accent"] as const).map((field) => {
                const label = pick(labels[field], locale);
                return (
                  <div key={field} data-palette-field="">
                    <span>{label}</span>
                    <ColorPicker
                      label={title + " · " + label}
                      value={colors[field]}
                      side="bottom"
                      align="center"
                      onChange={(value) =>
                        setTheme((current) => ({
                          ...current,
                          [scheme]: { ...current[scheme], [field]: value },
                        }))
                      }
                    />
                    <code>{colors[field]}</code>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {current && (
        <>
          {(theme.typography || theme.strength !== undefined) && (
            <SettingsSwitchRow
              label={only}
              switchAriaLabel={only}
              checked={colorsOnly}
              description={pick(
                {
                  zh: "保留自己的字体、行距和代码换行设置。",
                  en: "Keep your fonts, spacing and code wrapping.",
                },
                locale,
              )}
              onCheckedChange={setColorsOnly}
            />
          )}
          {!colorsOnly && (
            <details data-reading-options="">
              <summary>
                <CaretDown aria-hidden="true" size={12} />
                {pick({ zh: "纸面与排版", en: "Paper and typography" }, locale)}
              </summary>
              <SettingsSliderRow
                label={strength}
                ariaLabel={strength}
                decreaseLabel={pick(
                  { zh: "减弱纸面材质", en: "Decrease material strength" },
                  locale,
                )}
                increaseLabel={pick(
                  { zh: "增强纸面材质", en: "Increase material strength" },
                  locale,
                )}
                step={10}
                min={0}
                max={100}
                unit="%"
                value={theme.strength ?? 100}
                onValueChange={(strength) => setTheme({ ...theme, strength })}
              />
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  setTheme({
                    ...theme,
                    typography: portableTypography(current),
                    strength: theme.strength ?? 100,
                  })
                }
              >
                {pick({ zh: "带入当前排版", en: "Use current typography" }, locale)}
              </Button>
              {theme.typography && (
                <DeskTypography
                  locale={locale}
                  values={theme.typography}
                  update={(patch) =>
                    setTheme({ ...theme, typography: { ...theme.typography!, ...patch } })
                  }
                />
              )}
            </details>
          )}
        </>
      )}
      {((name && !safePaletteName(name)) || duplicate || lowContrast) && (
        <span role="alert">
          {pick(
            !safePaletteName(name) && name
              ? {
                  zh: "请移除路径分隔符、尖括号或控制字符。",
                  en: "Remove path separators, angle brackets or control characters.",
                }
              : duplicate
                ? {
                    zh: "已有同名主题，请换一个名称。",
                    en: "Choose a different name for this theme.",
                  }
                : {
                    zh: "强调色对比度不足，请调深浅色模式的强调色，或调亮深色模式的强调色。",
                    en: "Darken the light accent or brighten the dark accent to improve contrast.",
                  },
            locale,
          )}
        </span>
      )}
      <div data-palette-tools="">
        {deleting ? (
          <>
            <span>{pick({ zh: "删除这个主题？", en: "Delete this theme?" }, locale)}</span>
            <Button size="xs" variant="ghost" onClick={() => setDeleting(false)}>
              {cancel}
            </Button>
            <Button size="xs" variant="default" onClick={() => onRemove(initial)}>
              {pick({ zh: "确认删除", en: "Confirm deletion" }, locale)}
            </Button>
          </>
        ) : (
          <>
            {editing && (
              <Button size="xs" variant="ghost-muted" onClick={() => setDeleting(true)}>
                <Trash size={13} aria-hidden="true" />
                {pick({ zh: "删除", en: "Delete" }, locale)}
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!valid}
              onClick={() => downloadPalette(result)}
            >
              <DownloadSimple size={13} aria-hidden="true" />
              {pick({ zh: "导出", en: "Export" }, locale)}
            </Button>
            <span data-palette-spacer="">
              {pick(
                {
                  zh: current ? "保存到本机，导出文件可分享" : "导出文件可分享",
                  en: current
                    ? "Save locally or export a file to share."
                    : "Export a file to share.",
                },
                locale,
              )}
            </span>
            {editing && (
              <Button
                size="xs"
                variant="ghost"
                disabled={!valid || name.toLowerCase() === initial.name.toLowerCase()}
                onClick={() => onSave({ ...result, id: `custom-${randomUUID()}` })}
              >
                {pick({ zh: "另存并应用", en: "Save as new and apply" }, locale)}
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setTheme(initial);
                setSource("current");
                setColorsOnly(false);
              }}
            >
              {pick({ zh: "还原", en: "Reset changes" }, locale)}
            </Button>
            <Button size="xs" variant="ghost" onClick={onCancel}>
              {cancel}
            </Button>
            <Button size="xs" variant="default" disabled={!valid} onClick={() => onSave(result)}>
              {pick(
                editing ? { zh: "保存", en: "Save" } : { zh: "保存并应用", en: "Save and apply" },
                locale,
              )}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function PaletteSample({
  current,
  theme,
  scheme,
  title,
  locale,
}: {
  current?: Typography | undefined;
  theme: CustomPalette;
  scheme: Scheme;
  title: string;
  locale: PaletteLocale;
}) {
  const reading = theme.typography;
  return (
    <div
      {...swatchProps(scheme, theme.id, theme[scheme], theme.strength)}
      key={reading ? "theme" : "personal"}
      data-ui-font={reading?.ui.family}
      data-code-font={reading?.code.family}
      ref={(element) => {
        if (!element || !reading) return;
        const fonts = typographyPreferences(reading);
        applyAppearanceFontVariables(element, {
          sans: fonts.fontFamilySans ?? "",
          code: fonts.fontFamilyCode ?? "",
          composer: "",
          sizeInterface: reading.ui.size,
          sizePrompt: reading.ui.size,
          sizeCode: reading.code.size,
          readingSpacing: reading.spacing,
          readingWeight: reading.weight,
          smoothing: false,
          separate: false,
        });
      }}
    >
      <strong>{title}</strong>
      <p>
        {pick(
          { zh: "湖边的清晨，雾还没有散。", en: "Morning by the lake. The mist still lingers." },
          locale,
        )}
      </p>
      <code data-wrap={reading?.wrap ?? current?.wrap}>
        {"const pages = notes.filter(isStarred)"}
      </code>
    </div>
  );
}
