import { useState } from "react";
import { SettingsSelect } from "../fields/SettingsFields";
import { ColorPicker } from "~/ui/color-picker/ColorPicker";
import { contrastRatio, FALLBACK_HEX_COLOR, rgbToHex } from "~/ui/color-picker/colorMath";
import { DownloadSimple, Trash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  exportPalette,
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

function download(theme: CustomPalette) {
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
const paper = rgbToHex({ r: 255, g: 255, b: 255 });

export function DeskPaletteEditor({
  initial,
  locale,
  options,
  copyFrom,
  onSave,
  onCancel,
  onRemove,
}: Pick<DeskPalette, "onSave" | "onRemove"> & {
  initial: CustomPalette;
  locale: PaletteLocale;
  options: readonly { id: Palette; name: string }[];
  copyFrom: (id?: Palette) => Record<Scheme, DeskColors>;
  onCancel: () => void;
}) {
  const [theme, setTheme] = useState(initial);
  const [source, setSource] = useState<Palette | "current">("current");
  const [deleting, setDeleting] = useState(false);
  const editing = options.some((o) => o.id === theme.id);
  const name = theme.name.trim();
  const duplicate = options.some(
    (o) => o.id !== theme.id && o.name.toLowerCase() === name.toLowerCase(),
  );
  const lowContrast =
    contrastRatio(theme.light.accent, paper) < 4.5 ||
    contrastRatio(theme.dark.accent, FALLBACK_HEX_COLOR) < 4.5;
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
              <div {...swatchProps(scheme, theme.id, colors)}>
                <strong>{title}</strong>
                <span>{pick({ zh: "[示例字体]", en: "[Sample text]" }, locale)}</span>
              </div>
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
      {(duplicate || lowContrast) && (
        <span role="alert">
          {pick(
            duplicate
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
              disabled={!name || duplicate || lowContrast}
              onClick={() => download({ ...theme, name })}
            >
              <DownloadSimple size={13} aria-hidden="true" />
              {pick({ zh: "导出", en: "Export" }, locale)}
            </Button>
            <span data-palette-spacer="">
              {pick(
                { zh: "仅本次预览有效，导出可保留", en: "Export to keep beyond this session" },
                locale,
              )}
            </span>
            <Button size="xs" variant="ghost" onClick={onCancel}>
              {cancel}
            </Button>
            <Button
              size="xs"
              variant="default"
              disabled={!name || duplicate || lowContrast}
              onClick={() => onSave({ ...theme, name })}
            >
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
