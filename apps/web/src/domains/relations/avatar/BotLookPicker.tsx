import {
  botLookOptions,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
  type BotLook,
} from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { useState, type CSSProperties } from "react";
import {
  portraitManifest,
  resolvePaintedPortrait,
} from "~/assets/avatars/painted/portraitFramePack";
import { recolorPixels } from "~/assets/avatars/painted/paintPortrait";
import { neighborTone } from "~/assets/avatars/neighborTone";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { ArrowCounterClockwise, Check } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { NeighborAvatar, type NeighborPortraitVariant } from "./NeighborAvatar";
import "./bot-look-picker.css";

type AccessoryKind = keyof typeof portraitManifest.accessories;

function AccessorySwatch({
  look,
  kind,
  index,
}: {
  look: BotLook;
  kind: AccessoryKind;
  index: number;
}) {
  if (!index) return <span data-slot="wardrobe-none" aria-hidden="true" />;
  const pack = resolvePaintedPortrait(look);
  const sprite = portraitManifest.accessories[kind][index - 1];
  if (!pack || !sprite) return null;
  const scale = Math.min(50 / sprite.w, 39 / sprite.h);
  return (
    <span
      data-slot="wardrobe-accessory"
      aria-hidden="true"
      style={{
        width: sprite.w * scale,
        height: sprite.h * scale,
        backgroundImage: `url("${pack.accessorySrc}")`,
        backgroundSize: `${1536 * scale}px ${1024 * scale}px`,
        backgroundPosition: `${-sprite.x * scale}px ${-sprite.y * scale}px`,
      }}
    />
  );
}

function GeometrySwatch({ look, variant }: { look: BotLook; variant: NeighborPortraitVariant }) {
  // Garment tiles show the unoccluded neckline and fabric; the live portrait
  // still reflects the selected hairstyle and every other customization.
  const pack = resolvePaintedPortrait(variant === "half-body" ? { ...look, hair: 0 } : look);
  if (!pack) return null;
  const size = variant === "half-body" ? 128 : 88;
  return (
    <span data-slot="wardrobe-geometry" data-kind={variant} aria-hidden="true">
      <span
        style={{
          width: size,
          height: size,
          backgroundImage: `url("${pack.artSrc}")`,
          backgroundSize: `${5 * size}px ${pack.hairCount * size}px`,
          backgroundPosition: `${-pack.pose.outfit * size}px ${-pack.pose.hair * size}px`,
        }}
      />
    </span>
  );
}

function LookOption({
  label,
  choices,
  lookFor,
  preview,
  accessory,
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
  accessory?: AccessoryKind;
  swatch?: (index: number) => string;
  allowed?: readonly number[] | undefined;
  value: number;
  onChange: (next: BotLook) => void;
  disabled: boolean;
}) {
  const items = choices
    .map((title, index) => ({ value: index, label: title }))
    .filter((item) => !allowed || allowed.includes(item.value));
  if (items.length < 2) return null;
  return (
    <fieldset
      data-slot="look-option"
      aria-label={label}
      data-kind={swatch ? "swatch" : accessory ? "accessory" : "geometry"}
      disabled={disabled}
    >
      <legend>
        {label}
        <span data-slot="wardrobe-selected-label">
          {items.find((item) => item.value === value)?.label}
        </span>
      </legend>
      <div
        data-slot="wardrobe-options"
        style={{ "--wardrobe-count": items.length } as CSSProperties}
      >
        {items.map((item) => (
          <button
            key={item.value}
            type="button"
            data-slot="wardrobe-option"
            aria-label={item.label}
            aria-pressed={item.value === value}
            disabled={disabled}
            onClick={() => onChange(lookFor(item.value))}
          >
            {swatch ? (
              <span
                data-slot="wardrobe-swatch"
                aria-hidden="true"
                style={{ backgroundColor: swatch(item.value) }}
              />
            ) : accessory ? (
              <span data-slot="wardrobe-object">
                <AccessorySwatch look={lookFor(item.value)} kind={accessory} index={item.value} />
              </span>
            ) : preview ? (
              <GeometrySwatch look={lookFor(item.value)} variant={preview} />
            ) : null}
            <span data-slot="wardrobe-option-label">{item.label}</span>
            {item.value === value && (
              <span data-slot="wardrobe-check" aria-hidden="true">
                <Check size={11} weight="bold" />
              </span>
            )}
          </button>
        ))}
      </div>
    </fieldset>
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
  }[look.id];
  const pigmentSwatch = (material: "skin" | "hair" | "cloth", index: number) => {
    const pose = pack?.pose;
    const pigment =
      material === "skin"
        ? (pose?.skin ?? [216, 158, 113])
        : material === "hair"
          ? (pose?.hairPigment ?? [83, 72, 68])
          : (pose?.clothPigment ?? [141, 140, 128]);
    const pixels = new Uint8ClampedArray([...pigment, 255]);
    recolorPixels(
      pixels,
      new Uint8ClampedArray([
        material === "skin" ? 255 : 0,
        material === "cloth" ? 255 : 0,
        material === "hair" ? 255 : 0,
        255,
      ]),
      {
        skin: material === "skin" ? index : 0,
        hairColor: material === "hair" ? index : 0,
        color: material === "cloth" ? index : 0,
      },
    );
    // oxlint-disable-next-line exodus/no-hardcoded-color-literals -- Render the measured artwork pigment through the actual palette function, not a theme color.
    return `rgb(${pixels[0]} ${pixels[1]} ${pixels[2]})`;
  };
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
  const { frames: _frames, ...withoutFrames } = look;
  void _frames;
  const frameChoice = look.accessories & 1 ? (look.frames ?? 0) + 1 : 0;
  const withFrames = (i: number): BotLook => ({
    ...withoutFrames,
    accessories: i ? 1 : 0,
    ...(i > 1 ? { frames: i - 1 } : {}),
  });
  return (
    <section
      data-slot="bot-look-picker"
      aria-label={appearance}
      style={{ "--ex-neighbor-tone": neighborTone(look) } as CSSProperties}
    >
      <div data-slot="look-editor">
        <div data-slot="look-preview">
          <div data-slot="look-portraits">
            <NeighborAvatar
              avatar={avatar}
              variant="half-body"
              surface="picker"
              size={232}
              name={displayName}
              decorative={false}
              gesture="interactive"
            />
            <NeighborAvatar
              avatar={avatar}
              variant="headshot"
              surface="picker"
              size={44}
              name={displayName}
            />
          </div>
          <span data-slot="wardrobe-preview-name">{displayName}</span>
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
                  swatch={(i) => pigmentSwatch("cloth", i)}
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
                  swatch={(i) => pigmentSwatch("hair", i)}
                  lookFor={(hairColor) => ({ ...look, hairColor })}
                  onChange={change}
                />
                <LookOption
                  label={gt("Skin tone")}
                  choices={[gt("Original"), gt("Lighter"), gt("Deeper")]}
                  value={look.skin}
                  allowed={options.skins}
                  disabled={disabled}
                  swatch={(i) => pigmentSwatch("skin", i)}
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
                  accessory="glasses"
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
                    accessory="earrings"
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
                  accessory="clips"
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
