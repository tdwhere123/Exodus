import { T, Var, useGT } from "gt-react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ViewProps } from "~/space/viewRegistry";
import { ChatCircle, FlowArrow } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import "./secondary-views.css";

function appendWorkflowReference(reference: string): void {
  const active = defaultInteractionTargetStore.getActiveTarget();
  if (!active) return;
  const current = defaultInteractionTargetStore.getDraft(active.conversationId)?.text ?? "";
  const next = current.trim().length > 0 ? `${current}\n${reference}` : reference;
  defaultInteractionTargetStore.setDraftText(active.conversationId, next);
}

export default function WorkflowResourceView({ resource, visible }: ViewProps<"workflow">) {
  const gt = useGT();
  const label = resource.workflow ?? resource.runId;
  const reference = `Workflow ${label} (${resource.runId})`;

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="workflow"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Workflow {label}", { label })}
    >
      <header data-slot="secondary-resource-header">
        <div data-slot="secondary-resource-heading">
          <FlowArrow size={15} aria-hidden="true" />
          <span data-slot="secondary-resource-title">
            <Var>{label}</Var>
          </span>
          <Badge variant="secondary">{gt("Workflow")}</Badge>
        </div>
        <div data-slot="secondary-resource-actions">
          <Button size="xs" variant="ghost" onClick={() => appendWorkflowReference(reference)}>
            <ChatCircle size={13} aria-hidden="true" />
            <T>Reference in chat</T>
          </Button>
        </div>
      </header>
      <div data-slot="secondary-resource-body">
        <div data-slot="secondary-resource-card">
          <p data-slot="secondary-resource-subtitle">
            <T>Optional workflow run view loaded on demand when enabled in Spaces &amp; Views.</T>
          </p>
          <dl data-slot="secondary-resource-meta-grid">
            <div data-slot="secondary-resource-meta-item">
              <dt data-slot="secondary-resource-meta-label">
                <T>Run ID</T>
              </dt>
              <dd data-slot="secondary-resource-meta-value">{resource.runId}</dd>
            </div>
            {resource.workflow ? (
              <div data-slot="secondary-resource-meta-item">
                <dt data-slot="secondary-resource-meta-label">
                  <T>Workflow</T>
                </dt>
                <dd data-slot="secondary-resource-meta-value">{resource.workflow}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>
    </section>
  );
}
