import { formatBotLook, type BotLook } from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import { SELECTABLE_NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { Check } from "~/ui/icons";
import { NeighborAvatar } from "./NeighborAvatar";
import "./portrait-choices.css";

export function PortraitChoices({
  selected,
  disabled,
  onPick,
  showNames = false,
}: {
  selected: NeighborAvatarId | BotLook | null;
  disabled: boolean;
  onPick: (id: NeighborAvatarId) => void;
  showNames?: boolean;
}) {
  const gt = useGT();
  const current = typeof selected === "string" ? selected : selected?.id;
  return (
    <div data-relation="portrait-options" data-wardrobe-characters={showNames ? "" : undefined}>
      {SELECTABLE_NEIGHBOR_AVATARS.map(({ id, displayName }) => {
        const active = current === id;
        const avatar =
          active && selected && typeof selected !== "string" ? formatBotLook(selected) : id;
        return (
          <button
            type="button"
            key={id}
            disabled={disabled}
            aria-label={gt("{name} portrait", { name: displayName })}
            aria-pressed={active}
            onClick={() => onPick(id)}
          >
            <NeighborAvatar
              surface="picker"
              avatar={avatar}
              name={displayName}
              shape="soft-round"
              size={44}
            />
            {showNames && (
              <span data-slot="wardrobe-character-name" aria-hidden="true">
                {displayName}
              </span>
            )}
            {active && (
              <span data-relation="portrait-selected" aria-hidden="true">
                <Check size={9} weight="bold" />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
