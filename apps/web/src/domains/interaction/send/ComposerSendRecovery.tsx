import { T } from "gt-react";

import { Button } from "~/ui/primitives/button";

export function ComposerSendRecovery({
  onRetry,
  onDismiss,
}: {
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
}) {
  return (
    <div data-slot="composer-send-recovery" className="flex flex-wrap items-center gap-2">
      <span>
        <T>The original message may already have been sent.</T>
      </span>
      <Button size="xs" variant="ghost" disabled={onRetry === undefined} onClick={onRetry}>
        <T>Retry with same request ID</T>
      </Button>
      <Button size="xs" variant="ghost" onClick={onDismiss}>
        <T>I understand. Edit as new</T>
      </Button>
    </div>
  );
}
