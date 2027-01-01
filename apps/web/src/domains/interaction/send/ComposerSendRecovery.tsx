import { useGT } from "gt-react";

import { Button } from "~/ui/primitives/button";

export function ComposerSendRecovery({
  onRetry,
  onDismiss,
}: {
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  return (
    <div data-slot="composer-send-recovery" className="flex flex-wrap items-center gap-2">
      <span>
        {gt("The original message may already have been sent. A new message may duplicate it.")}
      </span>
      <Button size="xs" variant="ghost" disabled={onRetry === undefined} onClick={onRetry}>
        {gt("Check and retry original message")}
      </Button>
      <Button size="xs" variant="ghost" onClick={onDismiss}>
        {gt("Edit as a new message")}
      </Button>
    </div>
  );
}
