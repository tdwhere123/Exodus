import { useGT } from "gt-react";
import { CaretDown, CaretRight } from "~/ui/icons";
import { observeIntersection } from "~/lib/observeIntersection";
import { Button } from "~/ui/primitives/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { DiffFileStatus } from "../DiffFileStatus";
import { DiffFilePathCopyButton } from "../DiffFilePathCopyButton";

export function DiffFileCollapseToggle({
  filePath,
  fileKey,
  collapsed,
  onToggle,
  load,
}: {
  filePath: string;
  fileKey: string;
  collapsed: boolean;
  load?: () => void;
  onToggle: (fileKey: string) => void;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-micro"
            variant="ghost"
            className="-ms-0.5"
            aria-label={
              collapsed
                ? gt("Expand {path}", { path: filePath })
                : gt("Collapse {path}", { path: filePath })
            }
            aria-expanded={!collapsed}
            ref={(node) => {
              if (!node || !load) return;
              return observeIntersection(
                node,
                (entry) => {
                  if (entry.isIntersecting) load();
                },
                { rootMargin: "600px" },
              );
            }}
            data-diff-file-key={fileKey}
            onClick={(event) => {
              event.stopPropagation();
              onToggle(fileKey);
            }}
          />
        }
      >
        {collapsed ? (
          <CaretRight className="size-4 text-muted-foreground/80" />
        ) : (
          <CaretDown className="size-4 text-muted-foreground/80" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">{collapsed ? gt("Expand diff") : gt("Collapse diff")}</TooltipPopup>
    </Tooltip>
  );
}

export function DiffFileHeaderSuffix({
  filePath,
  workspaceRoot,
  hasStat,
  error,
  truncated,
  onRetry,
  onCopyError,
}: {
  filePath: string;
  workspaceRoot: string | undefined;
  hasStat: boolean;
  error: boolean;
  truncated: boolean;
  onRetry: (path: string) => void;
  onCopyError: ((error: Error, anchor: HTMLButtonElement) => void) | undefined;
}) {
  return (
    <>
      <span data-diff-copy-path className="inline-flex">
        <DiffFilePathCopyButton
          filePath={filePath}
          workspaceRoot={workspaceRoot}
          onCopyError={onCopyError}
        />
      </span>
      {hasStat ? (
        <DiffFileStatus error={error} truncated={truncated} retry={() => onRetry(filePath)} />
      ) : null}
    </>
  );
}
