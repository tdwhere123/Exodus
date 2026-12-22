import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ChatCircle, UsersThree } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { ComposerSwitchTarget } from "../composerProjection";

export function BotAvatarComposerFab({
  target,
  onOpen,
}: {
  readonly target: ComposerSwitchTarget | null;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const label = target?.label ? gt("Ask {name}…", { name: target.label }) : gt("Open composer");
  return (
    <div data-slot="fullscreen-composer-fab-wrap">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-slot="fullscreen-composer-fab"
              aria-label={label}
              onClick={onOpen}
            />
          }
        >
          {target && target.kind !== "room" && target.avatar ? (
            <NeighborAvatar
              name={target.label}
              avatar={target.avatar}
              size={46}
              surface="island"
              decorative
            />
          ) : target?.kind === "room" ? (
            <span data-slot="fullscreen-composer-fab-glyph" aria-hidden="true">
              <UsersThree size={22} weight="regular" />
            </span>
          ) : (
            <span data-slot="fullscreen-composer-fab-glyph" aria-hidden="true">
              <ChatCircle size={22} weight="regular" />
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="left">{label}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
