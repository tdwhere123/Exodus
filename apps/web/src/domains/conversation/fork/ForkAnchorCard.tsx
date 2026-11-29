import { T, useGT } from "gt-react";

import { GitFork } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import "./fork.css";

interface ForkAnchorCardProps {
  readonly title: string;
  readonly turnCount: number;
  readonly statusLabel?: string;
  readonly modelLabel: string;
  readonly onOpenFork: () => void;
}

export function ForkAnchorCard({
  title,
  turnCount,
  statusLabel,
  modelLabel,
  onOpenFork,
}: ForkAnchorCardProps) {
  const gt = useGT();
  const turnLabel = turnCount === 1 ? gt("1 turn") : gt("{count} turns", { count: turnCount });

  return (
    <div data-slot="fork-anchor">
      <div data-slot="fork-identity">
        <GitFork size={16} aria-hidden="true" />
        <div>
          <p data-slot="fork-anchor-title">{title}</p>
          <div data-slot="fork-meta" data-anchor="">
            <span>{turnLabel}</span>
            {statusLabel && <span>{statusLabel}</span>}
            <span
              data-slot="fork-model-tag"
              aria-label={gt("Fork model: {model}", { model: modelLabel })}
            >
              {modelLabel}
            </span>
          </div>
        </div>
      </div>
      <Button variant="ghost-muted" size="compact" onClick={onOpenFork}>
        <T>Open branch</T>
      </Button>
    </div>
  );
}
