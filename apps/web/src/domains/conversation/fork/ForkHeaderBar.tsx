import { T, Var, useGT } from "gt-react";
import type { ReactNode, Ref } from "react";

import {
  ArrowBendUpLeft,
  ArrowUDownLeft,
  CaretDown,
  ChatCircle,
  Folder,
  GitFork,
} from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";

import "./fork.css";

interface ForkHeaderBarProps {
  readonly title: string;
  readonly sourceLabel: string;
  readonly botAvatar?: ReactNode;
  readonly botName?: string;
  readonly projectName?: string | null;
  readonly modeBadge?: ReactNode;
  readonly statusBadge?: ReactNode;
  readonly modelControlSlot?: ReactNode;
  readonly workerLocationSlot?: ReactNode;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly onBringBack?: () => void;
  readonly companionOpen?: boolean;
  readonly companionAnchorRef?: Ref<HTMLButtonElement>;
  readonly onToggleCompanion?: () => void;
}

interface ForkComposerBannerProps {
  readonly title: string;
  readonly sourceLabel: string;
  readonly onBack: () => void;
  readonly onBringBack: () => void;
}

export function ForkHeaderBar({
  title,
  sourceLabel,
  botAvatar,
  botName,
  projectName,
  modeBadge,
  statusBadge,
  modelControlSlot,
  workerLocationSlot,
  backLabel,
  onBack,
  onBringBack,
  companionOpen = false,
  companionAnchorRef,
  onToggleCompanion,
}: ForkHeaderBarProps) {
  const gt = useGT();
  const back = backLabel ?? gt("Back to main");
  const bring = gt("Bring back conclusion");
  const hasDetails = Boolean(
    modeBadge || statusBadge || modelControlSlot || workerLocationSlot || projectName || botAvatar,
  );
  const source = botAvatar ?? sourceLabel;
  return (
    <header data-slot="fork-header">
      {onBack && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={back} onClick={onBack} />
            }
          >
            <ArrowBendUpLeft size={15} aria-hidden="true" />
          </TooltipTrigger>
          <TooltipPopup>
            {back} · {sourceLabel}
          </TooltipPopup>
        </Tooltip>
      )}
      <div data-slot="fork-identity">
        {onToggleCompanion ? (
          <button
            ref={companionAnchorRef}
            type="button"
            data-slot="fork-source"
            aria-label={botAvatar ? (botName ?? sourceLabel) : undefined}
            aria-pressed={companionOpen}
            onClick={onToggleCompanion}
          >
            {source}
          </button>
        ) : botAvatar || sourceLabel !== title ? (
          <span data-slot="fork-source">{source}</span>
        ) : null}
        <GitFork size={14} aria-hidden="true" />
        <h2>
          {hasDetails ? (
            <Popover>
              <PopoverTrigger
                data-slot="fork-details-trigger"
                aria-label={gt("Branch details: {title}", { title })}
              >
                <span>{title}</span>
                <CaretDown size={12} aria-hidden="true" />
              </PopoverTrigger>
              <PopoverPopup side="bottom" sideOffset={8} padding="none">
                <div data-slot="fork-details">
                  <PopoverTitle>
                    <span data-slot="fork-details-title">{title}</span>
                  </PopoverTitle>
                  <dl>
                    <dt>
                      <ChatCircle size={16} aria-hidden="true" />
                      {gt("Origin conversation")}
                    </dt>
                    <dd>
                      {sourceLabel}
                      {botName && botName !== sourceLabel && botName !== title && (
                        <small>{botName}</small>
                      )}
                    </dd>
                    {projectName && (
                      <>
                        <dt>
                          <Folder size={16} aria-hidden="true" />
                          {gt("Project")}
                        </dt>
                        <dd>{projectName}</dd>
                      </>
                    )}
                  </dl>
                  {(modeBadge || statusBadge) && (
                    <div data-slot="fork-details-meta">
                      {modeBadge}
                      {statusBadge}
                    </div>
                  )}
                  {modelControlSlot}
                  {workerLocationSlot}
                </div>
              </PopoverPopup>
            </Popover>
          ) : (
            title
          )}
        </h2>
      </div>
      {onBringBack && (
        <div data-slot="fork-actions">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost-muted"
                  size="compact"
                  aria-label={bring}
                  onClick={onBringBack}
                />
              }
            >
              <ArrowUDownLeft size={14} aria-hidden="true" />
              <span data-slot="fork-bring-label">{bring}</span>
            </TooltipTrigger>
            <TooltipPopup>
              {bring} · {sourceLabel}
            </TooltipPopup>
          </Tooltip>
        </div>
      )}
    </header>
  );
}

export function ForkComposerBanner({
  title,
  sourceLabel,
  onBack,
  onBringBack,
}: ForkComposerBannerProps) {
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="default" data-testid="fork-composer-banner">
        <ComposerBanner.Row data-slot="fork-composer-banner">
          <ComposerBanner.Icon>
            <GitFork size={14} aria-hidden="true" />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span data-slot="fork-banner-title">{title}</span>
            <ComposerBanner.Separator />
            <span data-slot="fork-banner-source">
              <T>
                Branch of <Var>{sourceLabel}</Var>
              </T>
            </span>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button size="xs" variant="ghost-muted" onClick={onBack}>
              <ArrowBendUpLeft size={12} aria-hidden="true" />
              <T>Back to main</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              data-slot="fork-banner-bring-back"
              onClick={onBringBack}
            >
              <ArrowUDownLeft size={12} aria-hidden="true" />
              <T>Bring back conclusion</T>
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
