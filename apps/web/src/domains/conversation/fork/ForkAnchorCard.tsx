import { T, useGT } from "gt-react";

import { Button } from "~/ui/primitives/button";

import "./fork.css";

interface ForkAnchorCardProps {
  readonly title: string;
  readonly turnCount: number | null;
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

  return (
    <div data-slot="fork-anchor">
      <div data-slot="fork-identity">
        <span data-slot="fork-anchor-dot" aria-hidden="true" />
        <p data-slot="fork-anchor-title">{title}</p>
        <div data-slot="fork-meta" data-anchor="">
          {turnCount !== null ? (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {turnCount === 1 ? gt("1 turn") : gt("{count} turns", { count: turnCount })}
              </span>
            </>
          ) : null}
          {statusLabel ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{statusLabel}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span
            data-slot="fork-model-tag"
            aria-label={gt("Fork model: {model}", { model: modelLabel })}
          >
            {modelLabel}
          </span>
        </div>
      </div>
      <Button variant="ghost-muted" size="compact" onClick={onOpenFork}>
        <T>Open branch</T>
        <span aria-hidden="true">→</span>
      </Button>
    </div>
  );
}
