import {
  botLookOptions,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
  type BotLook,
} from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import { resolvePaintedPortrait } from "~/assets/avatars/painted/portraitFramePack";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { ArrowCounterClockwise } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { NeighborAvatar, type NeighborPortraitVariant } from "./NeighborAvatar";
import "./bot-look-picker.css";

function LookOption({
  label,
  choices,
  lookFor,
  preview,
  swatch,
  allowed,
  value,
  onChange,
  disabled,
}: {
  label: string;
  choices: readonly string[];
  lookFor: (index: number) => BotLook;
  preview?: NeighborPortraitVariant;
  swatch?: (index: number) => string;
  allowed?: readonly number[] | undefined;
  value: number;
  onChange: (next: BotLook) => void;
  disabled: boolean;
}) {
  const id = useId();
  const items = choices
    .map((title, index) => ({ value: index, label: title }))
    .filter((item) => !allowed || allowed.includes(item.value));
  if (items.length < 2) return null;
  const colourChip = (index: number) =>
    swatch && (
      <span data-slot="look-swatch" aria-hidden="true" style={{ backgroundColor: swatch(index) }} />
    );
  return (
    <div data-slot="look-option">
      <label htmlFor={id}>{label}</label>
      <Select<number>
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(lookFor(next));
        }}
      >
        <SelectTrigger id={id} size="xs" variant="ghost" disabled={disabled}>
          {colourChip(value)}
          <SelectValue />
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <span data-slot="look-choice">
                {preview && (
                  <NeighborAvatar
                    avatar={formatBotLook(normalizeBotLook(lookFor(item.value)))}
                    name=""
                    variant={preview}
                    surface="picker"
                    size={preview === "half-body" ? 56 : 36}
                    gesture={false}
                  />
                )}
                {colourChip(item.value)}
                {item.label}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

type LookSection = "hair" | "outfit" | "accessories";

export function BotLookPicker({
  look: incoming,
  name,
  taken,
  disabled,
  onChange,
}: {
  look: BotLook;
  name: string;
  taken: boolean;
  disabled: boolean;
  onChange: (next: BotLook) => void;
}) {
  const gt = useGT();
  const [section, setSection] = useState<LookSection>("outfit");
  const look = normalizeBotLook(incoming);
  const options = botLookOptions(look);
  const pack = resolvePaintedPortrait(look);
  const avatar = formatBotLook(look);
  const original = normalizeBotLook(parseBotLook(look.id)!);
  const displayName = name.trim() || getNeighborAvatarById(look.id)!.displayName;
  const appearance = gt("Appearance");
  const change = (next: BotLook) => {
    const normalized = normalizeBotLook(next);
    const candidate = resolvePaintedPortrait(normalized);
    const hat = normalized.hat ?? 0;
    onChange(
      hat && candidate && (!candidate.pose.clip || ([6, 7].includes(hat) && !candidate.canTie))
        ? normalizeBotLook({ ...normalized, hat: 0 })
        : normalized,
    );
  };
  const hairChoices = {
    mira: [gt("Wavy bob"), gt("Low bun"), gt("Side braid"), gt("Loose long waves")],
    xi: [gt("Layered pixie"), gt("Chin-length bob"), gt("Low ponytail")],
    ada: [gt("Natural curls"), gt("Tapered coils"), gt("High puff")],
    clara: [gt("Shoulder waves"), gt("Straight long bob"), gt("Loose updo")],
    nila: [gt("Silver bun"), gt("Silver bob"), gt("Silver braid")],
    noah: [gt("Short curls"), gt("Tapered coils"), gt("Short twists")],
    finn: [gt("Natural curls"), gt("Side-parted waves"), gt("Curly shag")],
    ren: [gt("Side sweep"), gt("Crew cut"), gt("Curtain hair")],
    arun: [gt("Receding crop"), gt("Buzz cut"), gt("Shaved")],
    ellis: [gt("Silver short curls"), gt("Close-cropped silver"), gt("Shaved")],
    lan: [gt("Original")],
    hugo: [gt("Original")],
  }[look.id];
  const hairAccessories = pack?.pose.clip
    ? options.hats.filter((i) => pack.canTie || ![6, 7].includes(i))
    : options.hats.filter((i) => i === 0);
  const colors = [
    gt("Original"),
    gt("Teal"),
    gt("Wine"),
    gt("Ochre"),
    gt("Indigo"),
    gt("Sage"),
    gt("Lilac"),
    gt("Linen"),
    gt("Lake blue"),
    gt("Rose"),
    gt("Taupe"),
    gt("Brick"),
    gt("Pine"),
  ];
  const swatches: Readonly<Record<number, string>> = {
    0: "var(--ex-portrait-pigment-original)",
    5: "var(--ex-portrait-pigment-sage)",
    7: "var(--ex-portrait-pigment-linen)",
    8: "var(--ex-portrait-pigment-lake)",
    11: "var(--ex-portrait-pigment-brick)",
    12: "var(--ex-portrait-pigment-pine)",
  };
  const { frames: _frames, ...withoutFrames } = look;
  void _frames;
  const frameChoice = look.accessories & 1 ? (look.frames ?? 0) + 1 : 0;
  const withFrames = (i: number): BotLook => ({
    ...withoutFrames,
    accessories: i ? 1 : 0,
    ...(i > 1 ? { frames: i - 1 } : {}),
  });
  return (
    <section data-slot="bot-look-picker" aria-label={appearance}>
      <div data-slot="look-editor">
        <div data-slot="look-preview">
          <div data-slot="look-portraits">
            <NeighborAvatar
              avatar={avatar}
              variant="half-body"
              surface="picker"
              size={160}
              name={displayName}
              decorative={false}
              gesture="interactive"
            />
            <NeighborAvatar
              avatar={avatar}
              variant="headshot"
              surface="picker"
              size={32}
              name={displayName}
            />
          </div>
        </div>
        {pack ? (
          <div data-slot="look-controls">
            <div data-slot="look-toolbar">
              <SegmentedControl<LookSection>
                ariaLabel={appearance}
                value={section}
                onValueChange={setSection}
                items={[
                  { id: "outfit", label: gt("Outfit"), count: options.outfits.length },
                  { id: "hair", label: gt("Hair & skin") },
                  { id: "accessories", label: gt("Accessories") },
                ]}
              />
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt("Reset look")}
                title={gt("Reset look")}
                disabled={disabled || avatar === formatBotLook(original)}
                onClick={() => change(original)}
              >
                <ArrowCounterClockwise size={15} aria-hidden="true" />
              </Button>
            </div>
            {section === "outfit" && (
              <>
                <LookOption
                  label={gt("Clothing")}
                  choices={[
                    gt("Wool turtleneck"),
                    gt("Linen shirt"),
                    gt("Knit cardigan"),
                    gt("Denim jacket"),
                    gt("Winter coat"),
                  ]}
                  value={look.outfit - 19}
                  disabled={disabled}
                  preview="half-body"
                  lookFor={(i) => ({ ...look, outfit: 19 + i })}
                  onChange={change}
                />
                <LookOption
                  label={gt("Outfit color")}
                  choices={colors}
                  allowed={options.colors}
                  value={look.color}
                  swatch={(i) => swatches[i] ?? "var(--ex-portrait-pigment-original)"}
                  disabled={disabled}
                  lookFor={(color) => ({ ...look, color })}
                  onChange={change}
                />
              </>
            )}
            {section === "hair" && (
              <>
                <LookOption
                  label={gt("Hairstyle")}
                  choices={hairChoices}
                  allowed={options.hair}
                  value={look.hair}
                  disabled={disabled}
                  preview="headshot"
                  lookFor={(hair) => ({ ...look, hair })}
                  onChange={change}
                />
                <LookOption
                  label={gt("Hair color")}
                  choices={[gt("Original"), gt("Chestnut"), gt("Black"), gt("Silver")]}
                  value={look.hairColor}
                  allowed={options.hairColors}
                  disabled={disabled}
                  swatch={(i) =>
                    [
                      "var(--ex-portrait-pigment-smoky)",
                      "var(--ex-portrait-pigment-chestnut)",
                      "var(--ex-portrait-pigment-black)",
                      "var(--ex-portrait-pigment-silver)",
                    ][i] ?? "var(--ex-portrait-pigment-smoky)"
                  }
                  lookFor={(hairColor) => ({ ...look, hairColor })}
                  onChange={change}
                />
                <LookOption
                  label={gt("Skin tone")}
                  choices={[gt("Original"), gt("Lighter"), gt("Deeper")]}
                  value={look.skin}
                  allowed={options.skins}
                  disabled={disabled}
                  lookFor={(skin) => ({ ...look, skin })}
                  onChange={change}
                />
              </>
            )}
            {section === "accessories" && (
              <>
                <LookOption
                  label={gt("Eyewear")}
                  choices={[
                    gt("None"),
                    gt("Round glasses"),
                    gt("Dark square"),
                    gt("Oval frames"),
                    gt("Half-rim"),
                    gt("Cat-eye"),
                  ]}
                  value={frameChoice}
                  allowed={options.eyewear}
                  disabled={disabled}
                  preview="headshot"
                  lookFor={withFrames}
                  onChange={change}
                />
                {pack.pose.ear && (
                  <LookOption
                    label={gt("Earrings")}
                    choices={[
                      gt("None"),
                      gt("Gold studs"),
                      gt("Pearl studs"),
                      gt("Gold hoops"),
                      gt("Jade drops"),
                      gt("Little stars"),
                      gt("Silver cuffs"),
                    ]}
                    allowed={options.earrings}
                    value={look.ear ?? 0}
                    disabled={disabled}
                    preview="headshot"
                    lookFor={(ear) => ({ ...look, ear })}
                    onChange={change}
                  />
                )}
                <LookOption
                  label={gt("Hair accessory")}
                  choices={[
                    gt("None"),
                    gt("Gold barrette"),
                    gt("Pearl clip"),
                    gt("Tortoiseshell clip"),
                    gt("Sage clip"),
                    gt("Flower pin"),
                    gt("Velvet bow"),
                    gt("Fabric hair tie"),
                    gt("Dark bobby pin"),
                  ]}
                  allowed={hairAccessories}
                  value={hairAccessories.includes(look.hat ?? 0) ? (look.hat ?? 0) : 0}
                  disabled={disabled}
                  preview="headshot"
                  lookFor={(hat) => ({ ...look, hat })}
                  onChange={change}
                />
              </>
            )}
          </div>
        ) : (
          <div data-slot="look-controls">
            {gt("This portrait keeps its original illustration.")}
          </div>
        )}
      </div>
      <div role="status" data-slot="look-conflict">
        {taken ? gt("Another Bot uses this look. Change a detail to continue.") : null}
      </div>
    </section>
  );
}
