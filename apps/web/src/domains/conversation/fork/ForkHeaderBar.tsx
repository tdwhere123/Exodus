import { T, useGT } from "gt-react";
import type { Ref } from "react";

import { ArrowBendUpLeft, CaretDown, GitFork, IdentificationCard } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import "./fork.css";

interface ForkHeaderBarProps {
  readonly title: string;
  readonly sourceLabel: string;
  readonly modelLabel: string;
  readonly onBack: () => void;
  readonly onSelectModel: () => void;
  readonly onBringBack: () => void;
  readonly companionOpen?: boolean;
  readonly companionAnchorRef?: Ref<HTMLButtonElement>;
  readonly onToggleCompanion?: () => void;
}

export function ForkHeaderBar({
  title,
  sourceLabel,
  modelLabel,
  onBack,
  onSelectModel,
  onBringBack,
  companionOpen = false,
  companionAnchorRef,
  onToggleCompanion,
}: ForkHeaderBarProps) {
  const gt = useGT();
  const companionLabel = gt("Fork companion card");
  return (
    <header data-slot="fork-header">
      <div data-slot="fork-header-main">
        <Button variant="ghost-muted" size="compact" onClick={onBack}>
          <ArrowBendUpLeft aria-hidden="true" />
          <T>Back to main</T>
        </Button>
        <div data-slot="fork-identity">
          <GitFork size={16} aria-hidden="true" />
          <div>
            <h2>{title}</h2>
            <span data-slot="fork-meta">{sourceLabel}</span>
          </div>
        </div>
      </div>
      <div data-slot="fork-actions">
        <Tooltip>
          <TooltipTrigger
            render={<Button variant="secondary" size="sm-multiline" />}
            onClick={onSelectModel}
            aria-label={gt("Fork model: {model}", { model: modelLabel })}
          >
            {modelLabel}
            <CaretDown aria-hidden="true" />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Applies only to this Fork</T>
          </TooltipPopup>
        </Tooltip>
        <Button variant="outline" size="sm-multiline" onClick={onBringBack}>
          <T>Bring back conclusion</T>
        </Button>
        {onToggleCompanion && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={companionAnchorRef}
                  variant={companionOpen ? "secondary" : "ghost-muted"}
                  size="icon-sm"
                />
              }
              aria-pressed={companionOpen}
              aria-label={companionLabel}
              onClick={onToggleCompanion}
            >
              <IdentificationCard aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup>{companionLabel}</TooltipPopup>
          </Tooltip>
        )}
      </div>
    </header>
  );
}
