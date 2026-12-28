import {
  botLookOptions,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
  type BotLook,
} from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { useId, useState } from "react";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { skin as skinSwatch } from "~/assets/avatars/pastimes/portraitBrush";
import { costumes, portraitPigments } from "~/assets/avatars/portraitDetails";
import { textileColours } from "~/assets/avatars/portraitTextiles";
import { ArrowCounterClockwise, Play } from "~/ui/icons";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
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
  allowed?: readonly number[];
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
  look,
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
  const [replay, setReplay] = useState(0);
  const reducedMotion = useExodusReducedMotion();
  const appearance = gt("Appearance");
  const avatar = formatBotLook(look);
  const displayName = name.trim() || getNeighborAvatarById(look.id)!.displayName;
  const options = botLookOptions(look);
  const costume = costumes[look.id];
  const outfitIndex = options.outfits.indexOf(look.outfit);
  const originalCloth = [costume.wool, ...textileColours[look.id]][outfitIndex] ?? costume.wool;
  const originalLook = parseBotLook(look.id)!;
  const [gesture, firstCut, secondCut] = (
    {
      xi: [gt("Looks back, chin in hand"), gt("Workshop apron"), gt("Plaid shirt")],
      noah: [gt("Listens to a record"), gt("Breton sweater"), gt("Snowflake knit")],
      mira: [gt("Looks up from a book"), gt("Pinafore dress"), gt("Daisy blouse")],
      finn: [gt("Takes a photo"), gt("Pinstripe suit"), gt("Check tweed jacket")],
      ren: [gt("Shows a sketch"), gt("Studio apron"), gt("Yoked work jacket")],
      ada: [gt("Blows bubbles"), gt("Gingham blouse"), gt("Cherry print blouse")],
      arun: [gt("Cradles a kitten"), gt("Argyle vest"), gt("Piped waistcoat")],
      clara: [gt("Looks up from a cup"), gt("Ribbon blouse"), gt("Floral tea dress")],
      lan: [gt("Plays with a pinwheel"), gt("Plaid scarf"), gt("Embroidered leaf shawl")],
      ellis: [gt("Strums a ukulele"), gt("Western yoke shirt"), gt("Striped shirt")],
      nila: [gt("Greets a songbird"), gt("Vine embroidered cardigan"), gt("Jacquard cardigan")],
      hugo: [gt("Stargazes"), gt("Cable knit sweater"), gt("Mountain knit sweater")],
    } as const
  )[look.id];
  const outfits = [gt("Original outfit"), firstCut, secondCut];
  const eyewear = [
    gt("None"),
    look.id === "ren" ? gt("Gold frames") : gt("Round glasses"),
    gt("Dark square"),
    gt("Cat-eye"),
    gt("Half-rim"),
    gt("Amber hexagon"),
    gt("Gold frames"),
  ];
  const { frames = 0, ...withoutFrames } = look;
  const frameChoice = look.accessories & 1 ? frames + 1 : 0;
  const lookWithFrames = (choice: number): BotLook => ({
    ...withoutFrames,
    accessories: choice === 0 ? look.accessories & ~1 : look.accessories | 1,
    ...(choice > 1 ? { frames: choice - 1 } : {}),
  });
  const accessories = [
    ...(options.eyewear.length === 2 ? [{ bit: 1, label: eyewear[1] }] : []),
    { bit: 2, label: gt("Brooch") },
    ...(options.clip
      ? [{ bit: 4, label: look.id === "hugo" ? gt("Lapel pin") : gt("Hair clip") }]
      : []),
  ];
  return (
    <section data-slot="bot-look-picker" aria-label={appearance}>
      <div data-slot="look-editor">
        <div data-slot="look-preview">
          <div data-slot="look-portraits">
            <NeighborAvatar
              key={`${look.id}:${replay}`}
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
          {reducedMotion ? (
            <span data-slot="look-gesture">{gesture}</span>
          ) : (
            <Button
              type="button"
              size="compact"
              variant="ghost-muted"
              disabled={disabled}
              aria-label={gt("Replay action")}
              title={gt("Replay action")}
              onClick={() => setReplay((count) => count + 1)}
            >
              <Play size={12} weight="fill" aria-hidden="true" />
              <span>{gesture}</span>
            </Button>
          )}
        </div>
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
              disabled={disabled || avatar === formatBotLook(originalLook)}
              onClick={() => onChange(originalLook)}
            >
              <ArrowCounterClockwise size={15} aria-hidden="true" />
            </Button>
          </div>
          {section === "outfit" && (
            <>
              <LookOption
                label={gt("Clothing")}
                choices={outfits}
                value={outfitIndex}
                disabled={disabled}
                preview="half-body"
                lookFor={(index) => ({ ...look, outfit: options.outfits[index]! })}
                onChange={onChange}
              />
              <LookOption
                label={gt("Outfit color")}
                swatch={(index) => portraitPigments.wool[index - 1] ?? originalCloth}
                choices={[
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
                ]}
                value={look.color}
                disabled={disabled}
                lookFor={(color) => ({ ...look, color })}
                onChange={onChange}
              />
            </>
          )}
          {section === "hair" && (
            <>
              <LookOption
                label={gt("Hairstyle")}
                allowed={options.hair}
                choices={[gt("Original"), gt("Alternate"), gt("Side sweep"), gt("Curled fringe")]}
                value={look.hair}
                disabled={disabled}
                preview="headshot"
                lookFor={(hair) => ({ ...look, hair })}
                onChange={onChange}
              />
              <LookOption
                label={gt("Hair color")}
                swatch={(index) => portraitPigments.hair[index - 1] ?? costume.hair}
                choices={[
                  gt("Original"),
                  gt("Chestnut"),
                  gt("Black"),
                  gt("Silver"),
                  gt("Copper"),
                  gt("Hazelnut"),
                  gt("Honey"),
                  gt("Dark brown"),
                  gt("Ash"),
                  gt("Berry"),
                  gt("Blue-black"),
                ]}
                value={look.hairColor}
                disabled={disabled}
                lookFor={(hairColor) => ({ ...look, hairColor })}
                onChange={onChange}
              />
              <LookOption
                label={gt("Skin tone")}
                swatch={(skin) => skinSwatch({ ...look, skin })}
                choices={[
                  gt("Original"),
                  gt("Lighter"),
                  gt("Deeper"),
                  gt("Warm porcelain"),
                  gt("Light apricot"),
                  gt("Golden honey"),
                  gt("Wheat"),
                  gt("Amber"),
                  gt("Deep chestnut"),
                ]}
                value={look.skin}
                disabled={disabled}
                lookFor={(skin) => ({ ...look, skin })}
                onChange={onChange}
              />
              <LookOption
                label={gt("Facial hair")}
                allowed={options.beards}
                choices={[
                  gt("None"),
                  gt("Short beard"),
                  gt("Mustache"),
                  gt("Goatee"),
                  gt("Full beard"),
                  gt("Handlebar"),
                ]}
                value={look.beard ?? 0}
                disabled={disabled}
                preview="headshot"
                lookFor={(beard) => ({ ...look, beard })}
                onChange={onChange}
              />
            </>
          )}
          {section === "accessories" && (
            <>
              {options.eyewear.length > 2 && (
                <LookOption
                  label={gt("Eyewear")}
                  allowed={options.eyewear}
                  choices={eyewear}
                  value={frameChoice}
                  disabled={disabled}
                  preview="headshot"
                  lookFor={lookWithFrames}
                  onChange={onChange}
                />
              )}
              <LookOption
                label={gt("Earrings")}
                allowed={options.earrings}
                choices={[
                  gt("None"),
                  gt("Gold hoops"),
                  gt("Pearl studs"),
                  gt("Jade drops"),
                  gt("Little stars"),
                  gt("Silver cuffs"),
                ]}
                value={look.ear ?? 0}
                disabled={disabled}
                preview="headshot"
                lookFor={(ear) => ({ ...look, ear })}
                onChange={onChange}
              />
              <LookOption
                label={gt("Headwear")}
                allowed={options.hats}
                choices={[
                  look.id === "noah"
                    ? look.ear
                      ? gt("Earbuds")
                      : gt("Amber headphones")
                    : gt("None"),
                  look.id === "noah" ? gt("Teal headphones") : gt("Headphones"),
                  gt("Velvet headband"),
                  gt("Beret"),
                  gt("Beanie"),
                  gt("Daisy"),
                  gt("Starfish clip"),
                  gt("Plaid bow"),
                  gt("Pencil"),
                ]}
                value={look.hat ?? 0}
                disabled={disabled}
                preview="headshot"
                lookFor={(hat) => ({ ...look, hat })}
                onChange={onChange}
              />
              <div data-slot="look-extras">
                {accessories.map(({ bit, label }) => (
                  <label data-slot="look-accessory" key={bit}>
                    <Checkbox
                      checked={Boolean(look.accessories & bit)}
                      disabled={disabled}
                      onCheckedChange={(checked) => {
                        if (bit === 1) onChange(lookWithFrames(checked ? 1 : 0));
                        else
                          onChange({
                            ...look,
                            accessories: checked ? look.accessories | bit : look.accessories & ~bit,
                          });
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div role="status" data-slot="look-conflict">
        {taken ? gt("Another Bot uses this look. Change a detail to continue.") : null}
      </div>
    </section>
  );
}
