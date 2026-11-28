import { formatFilePathForClipboard } from "@exodus/client-runtime/content";
import { useGT } from "gt-react";
import { Check as CheckIcon, Copy as CopyIcon } from "~/ui/icons";
import { useRef } from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { anchoredToastManager } from "~/ui/layout/toast";
import { Button } from "~/ui/primitives/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";

export function DiffFilePathCopyButton({
  filePath,
  workspaceRoot,
  onCopyError,
}: {
  filePath: string;
  workspaceRoot: string | undefined;
  onCopyError?: ((error: Error, anchor: HTMLButtonElement) => void) | undefined;
}) {
  const gt = useGT();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) => {
      const anchor = ref.current;
      if (!anchor) return;
      if (onCopyError) {
        onCopyError(error, anchor);
        return;
      }
      anchoredToastManager.add({
        type: "error",
        title: gt("Failed to copy"),
        description: error.message,
        positionerProps: { anchor },
      });
    },
    timeout: 1000,
  });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={ref}
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt("Copy file path")}
            onClick={() =>
              copyToClipboard(formatFilePathForClipboard(filePath, workspaceRoot), undefined)
            }
          />
        }
      >
        {isCopied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
      </TooltipTrigger>
      <TooltipPopup>
        <p>{isCopied ? gt("Copied") : gt("Copy path")}</p>
      </TooltipPopup>
    </Tooltip>
  );
}
