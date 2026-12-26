import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { T } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { Button } from "~/ui/primitives/button";

const SubscriptionEditor = lazy(async () => ({
  default: (await import("../../automation/connected/ConnectedAutomationEditorModal"))
    .ConnectedAutomationEditorModal,
}));

export function InboxSubscriptionHint() {
  const environmentId = usePrimaryEnvironmentId();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [target, setTarget] = useState<typeof environmentId>(null);
  return (
    <span data-slot="inbox-state-description">
      <T>
        Add a subscription in Environment monitoring to receive updates. Connecting an account alone
        does not start notifications.
      </T>
      {environmentId && canOperate && (
        <>
          <Button size="compact" variant="ghost-muted" onClick={() => setTarget(environmentId)}>
            <T>New subscription</T>
          </Button>
          {target === environmentId && (
            <Suspense fallback={null}>
              <SubscriptionEditor
                open
                onOpenChange={(open) => {
                  if (!open) setTarget(null);
                }}
                defaultKind="subscription"
                hideWorkspaceFiles
              />
            </Suspense>
          )}
        </>
      )}
    </span>
  );
}
