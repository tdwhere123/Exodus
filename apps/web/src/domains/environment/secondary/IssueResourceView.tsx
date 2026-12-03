import { T, Var, useGT } from "gt-react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ViewProps } from "~/space/viewRegistry";
import { Bug, ChatCircle } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import "./secondary-views.css";

function appendIssueReference(reference: string): void {
  const active = defaultInteractionTargetStore.getActiveTarget();
  if (!active) return;
  const current = defaultInteractionTargetStore.getDraft(active.conversationId)?.text ?? "";
  const next = current.trim().length > 0 ? `${current}\n${reference}` : reference;
  defaultInteractionTargetStore.setDraftText(active.conversationId, next);
}

export default function IssueResourceView({ resource, visible }: ViewProps<"issue">) {
  const gt = useGT();
  const reference = `${resource.key} (${resource.scope})`;

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="issue"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Issue {key}", { key: resource.key })}
    >
      <header data-slot="secondary-resource-header">
        <div data-slot="secondary-resource-heading">
          <Bug size={15} aria-hidden="true" />
          <span data-slot="secondary-resource-title">
            <Var>{resource.key}</Var>
          </span>
          <Badge variant="secondary">{resource.tracker}</Badge>
        </div>
        <div data-slot="secondary-resource-actions">
          <Button size="xs" variant="ghost" onClick={() => appendIssueReference(reference)}>
            <ChatCircle size={13} aria-hidden="true" />
            <T>Reference in chat</T>
          </Button>
        </div>
      </header>
      <div data-slot="secondary-resource-body">
        <div data-slot="secondary-resource-card">
          <p data-slot="secondary-resource-subtitle">
            <T>
              Optional issue tracker view opened in the workspace without altering the active
              conversation target.
            </T>
          </p>
          <dl data-slot="secondary-resource-meta-grid">
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Key</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.key}</dd>
            </div>
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Scope</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.scope}</dd>
            </div>
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Tracker</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.tracker}</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}
