import { T, Var } from "gt-react";
import type { ReactNode, Ref } from "react";

import { ArrowBendUpLeft, ArrowUDownLeft, FolderSimple, GitFork } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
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
  backLabel,
  onBack,
  onBringBack,
  companionOpen = false,
  companionAnchorRef,
  onToggleCompanion,
}: ForkHeaderBarProps) {
  const hasActions = Boolean(modeBadge || statusBadge || modelControlSlot || onBack || onBringBack);

  return (
    <header data-slot="fork-header">
      <div data-slot="fork-identity">
        {botAvatar ? <span data-slot="fork-bot-avatar">{botAvatar}</span> : null}
        {onToggleCompanion ? (
          <button
            ref={companionAnchorRef}
            type="button"
            data-slot="fork-source"
            aria-pressed={companionOpen}
            onClick={onToggleCompanion}
          >
            {sourceLabel}
          </button>
        ) : (
          <span data-slot="fork-source">{sourceLabel}</span>
        )}
        {botName && botName !== sourceLabel ? (
          <span data-slot="fork-bot-name">{botName}</span>
        ) : null}
        <span data-slot="fork-separator" aria-hidden="true">
          /
        </span>
        <GitFork size={14} aria-hidden="true" />
        <h2>{title}</h2>
        {projectName ? (
          <Badge variant="outline" size="sm">
            <FolderSimple size={11} aria-hidden="true" />
            <span>{projectName}</span>
          </Badge>
        ) : null}
      </div>
      {hasActions && (
        <div data-slot="fork-actions">
          {modeBadge}
          {statusBadge}
          {modelControlSlot}
          {onBack && (
            <Button variant="ghost-muted" size="compact" onClick={onBack}>
              <ArrowBendUpLeft size={13} aria-hidden="true" />
              {backLabel ?? <T>Back to main</T>}
            </Button>
          )}
          {onBringBack && (
            <Button variant="outline" size="compact" onClick={onBringBack}>
              <T>Bring back conclusion</T>
            </Button>
          )}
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
