import type { Typography } from "~/appearance/deskTypography";
import { randomUUID } from "~/host/identity/clientIds";
import { useRef, useState } from "react";
import { SettingsGroup } from "../fields/SettingsFields";
import { rgbToHex } from "~/ui/color-picker/colorMath";
import { Check, DownloadSimple, PencilSimple, Plus, UploadSimple } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import {
  palettes,
  paletteLabel as pick,
  type PaletteLocale,
  swatchProps,
  schemes,
  importPalette,
  readablePalette,
  safePaletteName,
  portableTypography,
  type DeskPalette,
  type Mode,
  type Palette,
  type CustomPalette,
  type Scheme,
} from "~/appearance/deskPalette";
import { DeskPaletteEditor, downloadPalette } from "./DeskPaletteEditor";
import { DeskPalettePreview } from "./DeskPalettePreview";
import "./deskPalette.css";

const labels = {
  system: { zh: "跟随系统", en: "System" },
  light: { zh: "浅色", en: "Light" },
  dark: { zh: "深色", en: "Dark" },
};

// Resolve the preset's actual CSS color-mix in sRGB, without duplicating its formula in JS.
function sampleColors(node: Element, scheme: Scheme) {
  const style = getComputedStyle(node);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  function color(token: string) {
    ctx.fillStyle = style.getPropertyValue(token);
    ctx.fillRect(0, 0, 1, 1);
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    return rgbToHex({ r: pixel[0]!, g: pixel[1]!, b: pixel[2]! });
  }
  return {
    tint: color(scheme === "light" ? "--desk-tint" : "--desk-pigment"),
    accent: color("--ex-accent"),
  };
}

export function DeskPalettePicker({
  choices,
  custom,
  mode,
  onModeChange,
  onPick,
  onSave,
  onRemove,
  locale,
  typography,
  active = true,
}: DeskPalette & { locale: PaletteLocale; typography?: Typography | undefined; active?: boolean }) {
  const gallery = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<CustomPalette | null>(null);
  const [trial, setTrial] = useState<{ scheme: Scheme; palette: Palette } | null>(null);
  const preview = trial && custom.find((item) => item.id === trial.palette);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const title = pick({ zh: "配色模式", en: "Color mode" }, locale);
  const options: { id: Palette; name: string }[] = [
    ...Object.entries(palettes).map(([id, label]) => ({
      id: id as keyof typeof palettes,
      name: pick(label, locale),
    })),
    ...custom,
  ];
  const nameOf = (id: Palette) => options.find((o) => o.id === id)!.name;
  function copyFrom(base?: Palette) {
    function colors(scheme: Scheme) {
      const id = base ?? choices[scheme];
      return (
        custom.find((theme) => theme.id === id)?.[scheme] ??
        sampleColors(
          gallery.current!.querySelector(
            `[data-pigment="${id}"][data-palette-swatch="${scheme}"]`,
          )!,
          scheme,
        )
      );
    }
    const source = base ?? (choices.light === choices.dark ? choices.light : undefined);
    return {
      light: colors("light"),
      dark: colors("dark"),
      strength: custom.find((theme) => theme.id === source)?.strength ?? 100,
    };
  }
  function currentDraft(name = ""): CustomPalette {
    return {
      id: `custom-${randomUUID()}`,
      name,
      ...copyFrom(),
      ...(typography &&
        ![typography.ui, typography.code].some((font) => font.family.startsWith("installed:")) && {
          typography: portableTypography(typography),
        }),
    };
  }
  function exportCurrent() {
    const name = [...new Set(schemes.map((scheme) => nameOf(choices[scheme])))].join(" · ");
    const theme = currentDraft(safePaletteName(name) ? name : "Exodus");
    setError(false);
    if (readablePalette(theme)) downloadPalette(theme);
    else setDraft(theme);
  }
  async function load(source: File) {
    setLoading(true);
    try {
      const theme = source.size <= 65536 && importPalette(await source.text());
      if (theme) {
        setDraft(theme);
        setError(false);
        return;
      }
    } catch {
      // A file that disappeared after selection is also safe to retry.
    } finally {
      setLoading(false);
    }
    setError(true);
  }
  return (
    <SettingsGroup
      title={pick({ zh: "主题", en: "Theme" }, locale)}
      action={
        onModeChange ? (
          <SegmentedControl<Mode>
            size="sm"
            ariaLabel={title}
            value={mode}
            onValueChange={onModeChange}
            items={(["system", "light", "dark"] as const).map((id) => ({
              id,
              label: pick(labels[id], locale),
            }))}
          />
        ) : undefined
      }
    >
      <DeskPalettePreview
        locale={locale}
        swatch={
          trial &&
          swatchProps(trial.scheme, trial.palette, preview?.[trial.scheme], preview?.strength)
        }
      />
      <div data-palette-gallery="" ref={gallery}>
        {options.map(({ id: palette, name }) => {
          const theme = custom.find((item) => item.id === palette);
          const edit = pick({ zh: "编辑主题", en: "Edit theme" }, locale) + " · " + name;
          return (
            <div data-palette-pair="" key={palette}>
              <div data-palette-name="">
                <strong>{name}</strong>
                {theme && (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={edit}
                    disabled={!!draft || loading}
                    onClick={() => {
                      setDraft(theme);
                      setError(false);
                    }}
                  >
                    <PencilSimple size={13} aria-hidden="true" />
                  </Button>
                )}
              </div>
              {schemes.map((scheme) => {
                const label = pick(labels[scheme], locale) + " · " + name;
                const selected = active && choices[scheme] === palette;
                return (
                  <Tooltip key={scheme}>
                    <TooltipTrigger
                      render={<button type="button" />}
                      aria-label={label}
                      aria-pressed={selected}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") setTrial({ scheme, palette });
                      }}
                      onPointerLeave={() => setTrial(null)}
                      onFocus={(event) => {
                        if (event.currentTarget.matches(":focus-visible"))
                          setTrial({ scheme, palette });
                      }}
                      onBlur={() => setTrial(null)}
                      onClick={() => {
                        setTrial(null);
                        onPick(scheme, palette);
                      }}
                    >
                      <span
                        {...swatchProps(scheme, palette, theme?.[scheme], theme?.strength)}
                        aria-hidden="true"
                      />
                      {selected && <Check size={10} weight="bold" aria-hidden="true" />}
                    </TooltipTrigger>
                    <TooltipPopup>{label}</TooltipPopup>
                  </Tooltip>
                );
              })}
            </div>
          );
        })}
      </div>
      <div data-palette-tools="">
        {!draft && !loading && (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                setDraft(currentDraft());
                setError(false);
              }}
            >
              <Plus aria-hidden="true" size={13} />
              {pick({ zh: "创建主题", en: "Create theme" }, locale)}
            </Button>
            <Button size="xs" variant="ghost-muted" onClick={() => file.current?.click()}>
              <UploadSimple aria-hidden="true" size={13} />
              {pick({ zh: "导入", en: "Import" }, locale)}
            </Button>
            {active && (
              <Button size="xs" variant="ghost-muted" onClick={exportCurrent}>
                <DownloadSimple aria-hidden="true" size={13} />
                {pick({ zh: "导出分享", en: "Export to share" }, locale)}
              </Button>
            )}
            <input
              hidden
              ref={file}
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                const source = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (source) void load(source);
              }}
            />
          </>
        )}
        <div hidden={!active} data-palette-summary="" aria-live="polite">
          {schemes.map((scheme) => (
            <span key={scheme}>
              {pick(labels[scheme], locale)} · {nameOf(choices[scheme])}
            </span>
          ))}
        </div>
      </div>
      {error && (
        <span role="alert">
          {pick(
            {
              zh: "无法读取主题，请选择从这里导出的 JSON 文件。",
              en: "Choose a JSON theme exported from here.",
            },
            locale,
          )}
        </span>
      )}
      {draft && (
        <DeskPaletteEditor
          locale={locale}
          initial={draft}
          current={typography}
          options={options}
          copyFrom={copyFrom}
          onCancel={() => setDraft(null)}
          onSave={(theme) => {
            onSave(theme);
            setDraft(null);
          }}
          onRemove={(theme) => {
            onRemove(theme);
            setDraft(null);
          }}
        />
      )}
    </SettingsGroup>
  );
}
