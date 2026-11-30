import { T, Var, useGT } from "gt-react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ViewProps } from "~/space/viewRegistry";
import { ChatCircle, GitPullRequest } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import "./secondary-views.css";

function appendSecondaryDraftReference(reference: string): void {
  const active = defaultInteractionTargetStore.getActiveTarget();
  if (!active) return;
  const current = defaultInteractionTargetStore.getDraft(active.conversationId)?.text ?? "";
  const next = current.trim().length > 0 ? `${current}\n${reference}` : reference;
  defaultInteractionTargetStore.setDraftText(active.conversationId, next);
}

export default function PullRequestResourceView({ resource, visible }: ViewProps<"pr">) {
  const gt = useGT();
  const hostLabel = resource.host ?? gt("Default host");
  const reference = `PR #${resource.number} (${resource.repository})`;

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="pr"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Pull request {number}", { number: resource.number })}
    >
      <header data-slot="secondary-resource-header">
        <div data-slot="secondary-resource-heading">
          <GitPullRequest size={15} aria-hidden="true" />
          <span data-slot="secondary-resource-title">
            <T>
              Pull request #<Var>{resource.number}</Var>
            </T>
          </span>
          <Badge variant="outline">{resource.repository}</Badge>
        </div>
        <div data-slot="secondary-resource-actions">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => appendSecondaryDraftReference(reference)}
          >
            <ChatCircle size={13} aria-hidden="true" />
            <T>Reference in chat</T>
          </Button>
        </div>
      </header>
      <div data-slot="secondary-resource-body">
        <div data-slot="secondary-resource-card">
          <p data-slot="secondary-resource-subtitle">
            <T>
              Optional pull request view opened in the workspace without changing the active
              conversation target.
            </T>
          </p>
          <dl data-slot="secondary-resource-meta-grid">
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Repository</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.repository}</dd>
            </div>
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Pull request</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">#{resource.number}</dd>
            </div>
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Host</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{hostLabel}</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}
