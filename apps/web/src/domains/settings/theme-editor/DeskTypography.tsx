import type { CSSProperties, ReactNode } from "react";
import {
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
} from "@exodus/contracts/host";
import {
  SettingsGroup,
  SettingsDisclosure,
  SettingsSelect,
  SettingsSegmentedRow,
  SettingsSwitchRow,
} from "../fields/SettingsFields";
import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { ArrowCounterClockwise, CaretDown } from "~/ui/icons";
import { paletteLabel as pick, type PaletteLocale } from "~/appearance/deskPalette";

import { defaultTypography as defaults, type Typography } from "~/appearance/deskTypography";
import "./deskTypography.css";

function sizes(min: number, max: number) {
  return Array.from({ length: max - min + 1 }, (_, index) => ({
    value: String(min + index),
    label: `${min + index} px`,
  }));
}
const uiSizes = sizes(MIN_INTERFACE_FONT_SIZE, MAX_INTERFACE_FONT_SIZE);
const codeSizes = sizes(MIN_CODE_FONT_SIZE, MAX_CODE_FONT_SIZE);
const fields = {
  ui: {
    label: { zh: "界面字体", en: "Interface font" },
    size: { zh: "界面字号", en: "Interface size" },
    description: {
      zh: "界面为基准字号，正文与标题随比例调整",
      en: "Base UI size; prose and headings scale with it",
    },
    options: [
      ["misans", "MiSans"],
      ["inter", "Inter"],
    ],
    sizes: uiSizes,
  },
  code: {
    label: { zh: "等宽字体", en: "Monospace font" },
    size: { zh: "等宽字号", en: "Monospace size" },
    description: { zh: "用于代码块与行内代码", en: "Code blocks and inline code" },
    options: [["jetbrains", "JetBrains Mono"]],
    sizes: codeSizes,
  },
} as const;

const readingPresets = [
  { id: "compact", title: { zh: "紧凑", en: "Compact" }, size: 12, spacing: "compact" },
  { id: "daily", title: { zh: "标准", en: "Standard" }, size: 13, spacing: "standard" },
  { id: "reading", title: { zh: "舒展", en: "Comfortable" }, size: 15, spacing: "relaxed" },
] as const;

const sample = {
  author: "exodus",
  message: {
    zh: "《瓦尔登湖》的 12 条摘录整理好了。",
    en: "I’ve grouped the 12 passages from Walden.",
  },
  detail: {
    zh: "我把写清晨的那两段放在了一起，留了几行给你写感想。",
    en: "I put the two mornings side by side and left room for your thoughts.",
  },
  time: "09:42",
};
const excerpt = [
  { number: 8, change: "same", sign: " ", source: "export function readingList(notes: Note[]) {" },
  { number: 9, change: "del", sign: "−", source: "  return notes.map(note => note.title);" },
  {
    number: 9,
    change: "add",
    sign: "+",
    source: "  return notes.filter(note => note.starred).map(note => note.title);",
  },
  { number: 10, change: "same", sign: " ", source: "}" },
];
type DeskTypographyProps = {
  values: Typography;
  update: (patch: Partial<Typography>) => void;
  locale: PaletteLocale;
};

export function DeskTypography({
  values,
  update,
  locale,
  codeSettings,
}: DeskTypographyProps & { codeSettings?: ReactNode }) {
  const wrap = pick({ zh: "代码自动换行", en: "Wrap code" }, locale);
  const changed =
    (["ui", "code"] as const).some(
      (key) =>
        values[key].size !== defaults[key].size || values[key].family !== defaults[key].family,
    ) ||
    values.weight !== defaults.weight ||
    values.spacing !== defaults.spacing ||
    values.wrap !== defaults.wrap;
  return (
    <SettingsGroup
      title={pick({ zh: "阅读与排版", en: "Typography" }, locale)}
      action={
        <Button
          disabled={!changed}
          size="xs"
          variant="ghost-muted"
          onClick={() => update(defaults)}
        >
          <ArrowCounterClockwise />
          {pick({ zh: "恢复默认排版", en: "Reset typography" }, locale)}
        </Button>
      }
    >
      <div data-desk-font="ui">
        <div
          data-reading-presets=""
          role="group"
          aria-label={pick({ zh: "阅读密度", en: "Reading density" }, locale)}
        >
          {readingPresets.map((preset) => {
            const selected =
              values.ui.size === preset.size &&
              values.spacing === preset.spacing &&
              values.weight === "regular";
            return (
              <button
                key={preset.id}
                type="button"
                data-reading-preset={preset.id}
                aria-pressed={selected}
                style={{ "--preview-size": `${preset.size}px` } as CSSProperties}
                onClick={() =>
                  update({
                    ui: { ...values.ui, size: preset.size },
                    spacing: preset.spacing,
                    weight: "regular",
                  })
                }
              >
                <span data-reading-preset-preview="" aria-hidden="true">
                  <i>{locale === "zh" ? "文" : "Aa"}</i>
                  <span />
                  <span />
                </span>
                <strong>{pick(preset.title, locale)}</strong>
                <small>
                  {locale === "zh"
                    ? `界面 ${preset.size} · 正文 ${preset.size + 2}`
                    : `UI ${preset.size} · Body ${preset.size + 2}`}
                </small>
              </button>
            );
          })}
        </div>
        <DeskFontRow kind="ui" locale={locale} font={values.ui} update={(ui) => update({ ui })} />
        <div data-font-preview="message">
          <strong>{sample.author}</strong> <time>{sample.time}</time>
          <p>
            {pick(sample.message, locale)}
            <br />
            {pick(sample.detail, locale)}
          </p>
        </div>
        <details data-reading-options="">
          <summary>
            <CaretDown aria-hidden="true" size={12} />
            {pick({ zh: "字重与行距", en: "Weight and spacing" }, locale)}
          </summary>
          <SettingsSegmentedRow
            label={pick({ zh: "正文字重", en: "Text weight" }, locale)}
            value={values.weight}
            items={[
              ["regular", pick({ zh: "常规", en: "Regular" }, locale)],
              ["medium", pick({ zh: "中等", en: "Medium" }, locale)],
            ]}
            onValueChange={(weight) => update({ weight })}
          />
          <SettingsSegmentedRow
            label={pick({ zh: "阅读行距", en: "Line spacing" }, locale)}
            value={values.spacing}
            items={[
              ["compact", pick({ zh: "紧凑", en: "Compact" }, locale)],
              ["standard", pick({ zh: "标准", en: "Standard" }, locale)],
              ["relaxed", pick({ zh: "宽松", en: "Relaxed" }, locale)],
            ]}
            onValueChange={(spacing) => update({ spacing })}
          />
        </details>
      </div>
      <SettingsDisclosure
        slot="desk-code-options"
        summary={
          <>
            <CaretDown aria-hidden="true" size={12} />
            {codeSettings
              ? pick({ zh: "代码、差异与终端", en: "Code, diffs and terminal" }, locale)
              : pick({ zh: "代码排版", en: "Code typography" }, locale)}
          </>
        }
      >
        <div data-desk-font="code">
          <DeskFontRow
            kind="code"
            locale={locale}
            font={values.code}
            update={(code) => update({ code })}
          />
          <div data-font-preview="diff" data-wrap={values.wrap}>
            <header>
              readingList.ts <span>−1</span> <span>+1</span>
            </header>
            <code>
              {excerpt.map((line) => (
                <span key={line.sign + line.number} data-change={line.change}>
                  <span aria-hidden="true">{line.number}</span>
                  <span>{line.sign}</span>
                  <span>{line.source}</span>
                </span>
              ))}
            </code>
          </div>
          <SettingsSwitchRow
            label={wrap}
            switchAriaLabel={wrap}
            checked={values.wrap}
            description={pick(
              {
                zh: "对话中的单个代码块仍可单独切换。",
                en: "You can still override this for individual code blocks.",
              },
              locale,
            )}
            onCheckedChange={(wrap) => update({ wrap })}
          />
        </div>
        {codeSettings}
      </SettingsDisclosure>
    </SettingsGroup>
  );
}

function DeskFontRow({
  kind,
  locale,
  font,
  update,
}: {
  kind: keyof typeof fields;
  locale: PaletteLocale;
  font: typeof defaults.ui;
  update: (value: typeof defaults.ui) => void;
}) {
  const field = fields[kind];
  const title = pick(field.label, locale);
  const system = pick({ zh: "系统默认", en: "System default" }, locale);
  return (
    <FormRow
      label={title}
      description={pick(field.description, locale)}
      control={
        <>
          {(font.size !== defaults[kind].size || font.family !== defaults[kind].family) && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={pick({ zh: "重置" + title, en: "Reset " + title }, locale)}
              onClick={() => update(defaults[kind])}
            >
              <ArrowCounterClockwise />
            </Button>
          )}
          <span data-font-family="">
            <SettingsSelect
              ariaLabel={title}
              value={font.family}
              options={[
                ...field.options,
                ["system", system],
                ...(font.family.startsWith("installed:")
                  ? [[font.family, font.family.slice(10)] as const]
                  : []),
              ]}
              onValueChange={(family) => update({ ...font, family })}
            />
          </span>
          <SettingsSelect
            ariaLabel={pick(field.size, locale)}
            size="xs"
            triggerSlot="settings-compact-select"
            value={String(font.size)}
            options={field.sizes}
            onValueChange={(size) => update({ ...font, size: Number(size) })}
          />
        </>
      }
    />
  );
}
