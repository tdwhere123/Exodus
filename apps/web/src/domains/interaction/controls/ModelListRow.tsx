import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { Check as CheckIcon, Star as StarIcon } from "@phosphor-icons/react";
import { getDisplayModelName } from "./model/providerIconUtils";
import { Button } from "~/ui/primitives/button";
import { Badge } from "~/ui/primitives/badge";
import { Kbd } from "~/ui/primitives/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { cn } from "~/ui/cn";

export const ModelListRow = memo(function ModelListRow(props: {
  renderOption: (props: {
    className: string;
    disabled: boolean;
    children: ReactNode;
  }) => ReactElement;
  providerIcon?: ReactNode;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  instanceId: ProviderInstanceId;
  providerDisplayName: string;
  isFavorite: boolean;
  /** In Favorites every row is starred, so the star shows only on hover. */
  favoriteStarOnHover?: boolean;
  isSelected: boolean;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  const gt = useGT();
  const model = {
    slug: props.slug,
    name: props.name,
    subProvider: props.subProvider,
  };

  const row = props.renderOption({
    className: cn(
      "group relative w-full !min-w-0 max-w-full cursor-pointer",
      props.disabledReason && "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
    ),
    disabled: Boolean(props.disabledReason),
    children: (
      <>
        {props.providerIcon}
        <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <div
            className="min-w-0 truncate text-sm font-normal leading-snug"
            // Names the row in full on hover only when it is cut off.
            onPointerEnter={(event) => {
              const name = event.currentTarget;
              name.title = name.scrollWidth > name.clientWidth ? getDisplayModelName(model) : "";
            }}
          >
            {getDisplayModelName(model)}
            {/* The logo is decorative, so name the provider for screen readers. */}
            <span className="sr-only">, {props.providerDisplayName}</span>
          </div>
          {props.isSelected ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
          {props.subProvider ? (
            <span className="min-w-0 shrink truncate text-xs text-(color:--ex-text-muted)/70">
              {props.subProvider}
            </span>
          ) : null}
          {props.showNewBadge ? (
            <span
              className="shrink-0 rounded border border-(--ex-accent)/35 bg-(--ex-accent)/15 px-0.5 py-px text-3xs font-bold uppercase leading-none tracking-wide text-(color:--ex-accent)"
              aria-label={gt("New model")}
            >
              {gt("New", { $context: "badge on a newly added model" })}
            </span>
          ) : null}
          {props.unavailable ? (
            <Badge variant="outline" size="sm">
              <T context="badge on a model that cannot be selected">Unavailable</T>
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onToggleFavorite(props.instanceId, props.slug);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                  }}
                  disabled={Boolean(props.disabledReason)}
                  aria-label={
                    props.isFavorite ? gt("Remove from favorites") : gt("Add to favorites")
                  }
                >
                  <StarIcon
                    className={cn(
                      "size-3.5 sm:size-3",
                      props.isFavorite && "fill-current text-(color:--ex-warning)",
                      (!props.isFavorite || props.favoriteStarOnHover) &&
                        "opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 pointer-coarse:opacity-100",
                    )}
                  />
                </Button>
              }
            />
            <TooltipPopup side="top" align="center">
              {props.isFavorite ? gt("Remove from favorites") : gt("Add to favorites")}
            </TooltipPopup>
          </Tooltip>
          {props.jumpLabel ? <Kbd>{props.jumpLabel}</Kbd> : null}
        </div>
      </>
    ),
  });

  if (!props.disabledReason) {
    return row;
  }

  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="left" align="center">
        {props.disabledReason}
      </TooltipPopup>
    </Tooltip>
  );
});
