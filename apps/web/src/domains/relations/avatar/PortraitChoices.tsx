import { formatBotLook, type BotLook } from "@exodus/contracts/bot";
import { useGT } from "gt-react";
import type { KeyboardEvent } from "react";
import { neighborSelectionProps } from "~/assets/avatars/neighborTone";
import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { Check } from "~/ui/icons";
import { NeighborAvatar } from "./NeighborAvatar";
import "./portrait-choices.css";

/** Use the actual wrapped grid geometry rather than a hard-coded column count. */
function onChoiceKey(
  event: KeyboardEvent<HTMLButtonElement>,
  onPick: (id: NeighborAvatarId) => void,
) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
    return;
  const buttons = [
    ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
      ":scope > button:not(:disabled)",
    ) ?? []),
  ];
  const current = buttons.indexOf(event.currentTarget);
  if (current < 0) return;
  event.preventDefault();
  let next: HTMLButtonElement | undefined;
  if (event.key === "Home" || event.key === "End") {
    next = buttons[event.key === "Home" ? 0 : buttons.length - 1];
  } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = (event.key === "ArrowRight" ? 1 : -1) * (rtl ? -1 : 1);
    next = buttons[(current + step + buttons.length) % buttons.length];
  } else {
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const origin = event.currentTarget.getBoundingClientRect();
    const center = (rect: DOMRect) => rect.left + rect.width / 2;
    const candidates = buttons
      .map((button) => ({ button, rect: button.getBoundingClientRect() }))
      .filter(({ rect }) => (rect.top - origin.top) * direction > 1)
      .sort(
        (a, b) =>
          (a.rect.top - b.rect.top) * direction ||
          Math.abs(center(a.rect) - center(origin)) - Math.abs(center(b.rect) - center(origin)),
      );
    next = candidates[0]?.button;
  }
  if (!next || next === event.currentTarget) return;
  const choice = NEIGHBOR_AVATARS.find(({ id }) => id === next.dataset.neighborChoice);
  if (!choice) return;
  next.focus({ preventScroll: true });
  onPick(choice.id);
}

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
    <div
      data-relation="portrait-options"
      data-wardrobe-characters={showNames ? "" : undefined}
      {...neighborSelectionProps(selected)}
    >
      {NEIGHBOR_AVATARS.map(({ id, displayName }) => {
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
            data-neighbor-choice={id}
            onKeyDown={(event) => onChoiceKey(event, onPick)}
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
